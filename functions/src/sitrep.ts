// Situation report (C4): aggregate deterministically, let the model write prose, fall back to a template.
import { eventNow } from "@lifeline/shared";
import { db, getEvent, SITREP_MODEL } from "./core";
import { generateJson } from "./ai";

export async function generateSitrep(eventId: string): Promise<string | null> {
  const ev = await getEvent(eventId);
  if (!ev) return null;
  const [reports, atRisk, clusters] = await Promise.all([
    db.collection("reports").where("eventId", "==", eventId).get(),
    db.collection("atRisk").where("eventId", "==", eventId).get(),
    db.collection("clusters").where("eventId", "==", eventId).orderBy("maxUrgency", "desc").limit(5).get(),
  ]);
  const rs = reports.docs.map((d) => d.data());
  const open = rs.filter((r) => r.status !== "duplicate" && r.status !== "resolved");
  const stats = {
    reports: rs.filter((r) => r.status !== "duplicate").length,
    open: open.length,
    urgent: open.filter((r) => (r.urgency ?? 0) >= 70).length,
    injured: open.reduce((s, r) => s + (r.fields?.injured ?? 0), 0),
    peopleInOpenReports: open.reduce((s, r) => s + (r.fields?.people ?? 1), 0),
    duplicatesMerged: rs.filter((r) => r.status === "duplicate").length,
    resolved: rs.filter((r) => r.status === "resolved").length,
    atRisk: atRisk.size,
    atRiskHigh: atRisk.docs.filter((d) => d.get("confidence") === "high").length,
    smsReports: rs.filter((r) => r.source === "sms").length,
    onDeviceExtracted: rs.filter((r) => r.ai?.extractedBy === "on_device").length,
  };
  const topClusters = clusters.docs.map((d) => ({ place: d.get("summary") || d.get("geohash"), reports: d.get("reportCount"), maxUrgency: d.get("maxUrgency"), people: d.get("people") }));
  const now = eventNow(ev.clock);
  const context = { event: ev.name, status: ev.status, localTime: new Date(now).toLocaleString("en-GB", { timeZone: "Asia/Colombo" }), stats, topClusters };

  const res = await generateJson<{ text: string }>("C4", "c4_sitrep", "Sitrep", { context }, { model: SITREP_MODEL.value(), temperature: 0.3, timeoutMs: 40_000 });
  const text = res?.data?.text?.trim() || template(context);
  await db.collection("sitreps").add({ eventId, createdAt: Date.now(), eventTime: now, text, stats, model: res?.model ?? "template" });
  return text;
}

function template(c: { event: string; localTime: string; stats: Record<string, number>; topClusters: Array<{ place: string; reports: number; maxUrgency: number }> }) {
  const s = c.stats;
  const top = c.topClusters[0];
  return [
    `${c.event}, ${c.localTime}. ${s.open} open rescue requests (${s.urgent} urgent, ${s.injured} injured, ~${s.peopleInOpenReports} people).`,
    `${s.atRisk} people did not evacuate from impacted danger zones (${s.atRiskHigh} with recent location).`,
    top ? `Highest-urgency cluster: ${top.place} (${top.reports} reports, urgency ${top.maxUrgency}).` : "",
    `${s.duplicatesMerged} duplicate messages merged; ${s.resolved} resolved.`,
    `Priorities: urgent open requests first, then high-confidence non-evacuees.`,
  ].filter(Boolean).join(" ");
}
