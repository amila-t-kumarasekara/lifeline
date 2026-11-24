// SOS pipeline (plan §8): normalize → cloud extraction fallback (C2) → translation (C3) →
// deterministic urgency → deterministic dedupe → cluster → link to "didn't evacuate".
import { geohashForLocation } from "geofire-common";
import {
  coerceSosFields, decodePacket, findDuplicate, looksLikePacket, mergeFields, pointInGeometry, rulesExtract, urgencyScore,
  eventNow, type PolygonGeometry, type ReportDoc, type SosFields, type Lang,
} from "@lifeline/shared";
import { db, getEvent, GeoPoint, logger, SOS_RATE_LIMIT, FieldValue } from "./core";
import { generateJson } from "./ai";

const NON_ASCII = /[^\x00-\x7f]/;

async function inDangerZone(eventId: string, p: { lat: number; lng: number }): Promise<boolean> {
  const zs = await db.collection(`events/${eventId}/zones`).where("level", "==", "DANGER").get();
  return zs.docs.some((d) => pointInGeometry(p, JSON.parse(d.get("geojson")) as PolygonGeometry));
}

export async function processReport(id: string, r: ReportDoc & { point: GeoPoint | { lat: number; lng: number } }) {
  const ref = db.doc(`reports/${id}`);
  if (!(await ref.get()).exists) return; // deleted before we ran (e.g. replay restarted)
  const ev = await getEvent(r.eventId);
  const now = ev ? eventNow(ev.clock) : Date.now();
  const pt = "latitude" in r.point ? { lat: r.point.latitude, lng: r.point.longitude } : r.point;
  const update: Record<string, unknown> = { receivedAt: Date.now(), point: new GeoPoint(pt.lat, pt.lng), geohash: geohashForLocation([pt.lat, pt.lng]) };

  // Abuse guard: too many reports from one uid in 10 minutes → mark duplicate (never delete).
  if (r.uid) {
    const recent = await db.collection("reports").where("uid", "==", r.uid).where("deviceCreatedAt", ">=", r.deviceCreatedAt - 10 * 60_000).get();
    if (recent.size > SOS_RATE_LIMIT.value()) {
      await ref.update({ ...update, status: "duplicate", urgencyReasons: ["rate_limited"] });
      return;
    }
  }

  // 1. Extraction fallback (C2) when the phone had no model, or fields are thin.
  let fields: SosFields = coerceSosFields(r.fields) ?? { missing: ["people", "injured", "waterLevel", "situation"] };
  let ai = r.ai ?? { extractedBy: "rules" };
  const text = r.raw?.text?.trim();
  if (text && (ai.extractedBy === "rules" || fields.missing.length >= 3)) {
    const res = await generateJson<unknown>("C2", "c2_extract", "SosFields", { input: text });
    const cloud = res ? coerceSosFields(res.data) : null;
    if (cloud) {
      // Device/user-confirmed values win; the cloud fills gaps.
      const merged: SosFields = { ...cloud, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v != null)) } as SosFields;
      merged.missing = (cloud.missing ?? []).filter((m) => merged[m] == null);
      fields = merged;
      ai = { extractedBy: "cloud", model: res!.model, latencyMs: res!.latencyMs };
    } else if (ai.extractedBy === "rules" && !r.raw?.packet) {
      fields = { ...rulesExtract(text), ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v != null)) } as SosFields;
    }
  }

  // 2. Translation (C3) for coordinators.
  const translation: Partial<Record<Lang, string>> = {};
  if (text) {
    if (NON_ASCII.test(text) || (r.raw?.lang && r.raw.lang !== "en")) {
      const tr = await generateJson<{ detectedLang: string; en: string }>("C3", "c3_translate", "Translation", { input: text });
      if (tr?.data?.en) translation.en = tr.data.en;
    } else translation.en = text;
  }

  // 3. Deterministic urgency.
  const danger = await inDangerZone(r.eventId, pt);
  const { score, reasons } = urgencyScore({ fields, inDangerZone: danger, deviceCreatedAt: r.deviceCreatedAt, now });

  // 4. Deterministic dedupe within ~150 m (geohash-6 neighbourhood query by prefix).
  const gh = update.geohash as string;
  const prefix = gh.slice(0, 6);
  const near = await db.collection("reports").where("eventId", "==", r.eventId)
    .where("geohash", ">=", prefix).where("geohash", "<=", prefix + "").get();
  const byUid = r.uid ? await db.collection("reports").where("uid", "==", r.uid).get() : null;
  const cands = [...near.docs, ...(byUid?.docs ?? [])]
    .filter((d) => d.id !== id && d.get("eventId") === r.eventId)
    .map((d) => ({ id: d.id, uid: d.get("uid"), point: { lat: d.get("point").latitude, lng: d.get("point").longitude }, deviceCreatedAt: d.get("deviceCreatedAt"), people: d.get("fields")?.people, status: d.get("status") }));
  const dup = findDuplicate({ id, uid: r.uid, point: pt, deviceCreatedAt: r.deviceCreatedAt, people: fields.people, status: "new" }, cands);

  const clusterId = `${r.eventId}_${prefix}`;
  if (dup) {
    await db.runTransaction(async (tx) => {
      const oRef = db.doc(`reports/${dup.id}`);
      const o = await tx.get(oRef);
      const merged = mergeFields(o.get("fields") ?? { missing: [] }, fields);
      const u = urgencyScore({ fields: merged, inDangerZone: danger || !!o.get("inDangerZone"), deviceCreatedAt: o.get("deviceCreatedAt"), now });
      tx.update(oRef, { fields: merged, urgency: Math.max(u.score, o.get("urgency") ?? 0), urgencyReasons: u.reasons, mergedCount: FieldValue.increment(1), updatedAt: Date.now() });
      tx.update(ref, { ...update, fields, ai, translation, urgency: score, urgencyReasons: reasons, inDangerZone: danger, status: "duplicate", duplicateOf: dup.id, clusterId });
    });
  } else {
    await ref.update({ ...update, fields, ai, translation, urgency: score, urgencyReasons: reasons, inDangerZone: danger, clusterId, mergedCount: 0 });
  }

  // 5. Cluster aggregate (deterministic).
  await db.runTransaction(async (tx) => {
    const cRef = db.doc(`clusters/${clusterId}`);
    const c = await tx.get(cRef);
    const count = (c.get("reportCount") ?? 0) + (dup ? 0 : 1);
    const lm = fields.landmark || c.get("summary") || "";
    tx.set(cRef, {
      eventId: r.eventId, center: c.exists ? c.get("center") : new GeoPoint(pt.lat, pt.lng), geohash: prefix,
      reportCount: count, maxUrgency: Math.max(c.get("maxUrgency") ?? 0, score),
      people: (c.get("people") ?? 0) + (dup ? 0 : fields.people ?? 1), summary: lm, updatedAt: Date.now(),
    }, { merge: true });
  });

  // 6. Link to a "didn't evacuate" entry (same uid, or within ~200 m).
  const atRiskQ = await db.collection("atRisk").where("eventId", "==", r.eventId).get();
  for (const a of atRiskQ.docs) {
    const lp = a.get("lastPoint") as GeoPoint;
    const sameUser = r.uid && a.get("uid") === r.uid;
    const close = Math.abs(lp.latitude - pt.lat) < 0.002 && Math.abs(lp.longitude - pt.lng) < 0.002;
    if (sameUser || close) await a.ref.update({ linkedReportIds: FieldValue.arrayUnion(dup?.id ?? id) });
  }
  logger.info("report processed", { id, score, dup: dup?.id, extractedBy: ai.extractedBy });
}

/** SMS inbox → report. Packets are decoded deterministically; free text goes to C2. */
export async function processSms(id: string, msg: { from?: string; body: string; receivedAt?: number; eventId?: string }) {
  const eventId = msg.eventId ?? (await db.collection("events").where("status", "in", ["watch", "active", "impact"]).limit(1).get()).docs[0]?.id;
  if (!eventId) { await db.doc(`smsInbox/${id}`).update({ parsed: false, error: "no active event" }); return; }
  const ev = await getEvent(eventId);
  const now = ev ? eventNow(ev.clock) : Date.now();
  const body = msg.body.trim();
  let report: Omit<ReportDoc, "geohash"> & { geohash?: string; smsFrom?: string };

  if (looksLikePacket(body)) {
    try {
      const p = decodePacket(body, now);
      report = {
        eventId, source: "sms", raw: { packet: body, text: p.note },
        fields: { people: p.people, children: p.children, elderly: p.elderly, mobilityImpaired: p.mobilityImpaired, injured: p.injured,
          waterLevel: p.waterLevel, situation: p.situation, note: p.note, missing: [] },
        point: { lat: p.lat, lng: p.lng }, accuracyM: p.accuracyM ?? 100, deviceCreatedAt: p.createdAt ?? now,
        ai: { extractedBy: "rules", model: "packet-LL1" }, status: p.kind === "S" ? "resolved" : "new",
      };
      report.fields = coerceSosFields(report.fields) ?? report.fields;
      // Packet has no text worth extracting from: stop C2 from running in processReport.
      report.ai = { extractedBy: "on_device", model: "packet-LL1" };
    } catch (e) {
      await db.doc(`smsInbox/${id}`).update({ parsed: false, error: String(e) });
      return;
    }
  } else {
    // Free text with no coordinates: extract now; location unknown → placed at the event's centre and flagged.
    const res = await generateJson<unknown>("C2", "c2_extract", "SosFields", { input: body });
    const fields = (res && coerceSosFields(res.data)) || rulesExtract(body);
    const centre = await defaultPoint(eventId);
    report = {
      eventId, source: "sms", raw: { text: body }, fields, point: centre, accuracyM: 50_000, deviceCreatedAt: msg.receivedAt ?? now,
      ai: res ? { extractedBy: "cloud", model: res.model, latencyMs: res.latencyMs } : { extractedBy: "rules" }, status: "new",
    };
    if (!fields.missing.includes("landmark")) fields.missing.push("landmark");
  }
  const rRef = db.collection("reports").doc();
  await rRef.set({ ...report, smsFrom: msg.from ? msg.from.slice(0, -4).replace(/\d/g, "•") + msg.from.slice(-4) : null,
    point: new GeoPoint(report.point.lat, report.point.lng), geohash: geohashForLocation([report.point.lat, report.point.lng]) });
  await db.doc(`smsInbox/${id}`).update({ parsed: true, reportId: rRef.id });
}

async function defaultPoint(eventId: string) {
  const z = await db.collection(`events/${eventId}/zones`).where("level", "==", "DANGER").limit(1).get();
  if (z.empty) return { lat: 6.9271, lng: 79.8612 };
  const [x0, y0, x1, y1] = z.docs[0].get("bbox") as number[];
  return { lat: (y0 + y1) / 2, lng: (x0 + x1) / 2 };
}
