import Foundation

// Port of shared/risk/risk.ts — must reproduce shared/risk/test-fixtures.json exactly.
// Runs fully offline: GPS + cached zones → level, ETA, leave-by. No network, no model.

struct RiskConfig {
    var bufferDefaultMin = 60, bufferVulnerableMin = 120
    var walkKmhDefault = 4.5, walkKmhVulnerable = 3.0, detourFactor = 1.3
}

enum Risk {
    private static let rEarthKm = 6371.0088
    private static func rad(_ d: Double) -> Double { d * .pi / 180 }

    static func haversineKm(_ a: LatLng, _ b: LatLng) -> Double {
        let dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng)
        let h = pow(sin(dLat / 2), 2) + cos(rad(a.lat)) * cos(rad(b.lat)) * pow(sin(dLng / 2), 2)
        return 2 * rEarthKm * asin(min(1, sqrt(h)))
    }

    static func bearingDeg(_ a: LatLng, _ b: LatLng) -> Double {
        let y = sin(rad(b.lng - a.lng)) * cos(rad(b.lat))
        let x = cos(rad(a.lat)) * sin(rad(b.lat)) - sin(rad(a.lat)) * cos(rad(b.lat)) * cos(rad(b.lng - a.lng))
        return (atan2(y, x) * 180 / .pi + 360).truncatingRemainder(dividingBy: 360)
    }

    private static func inRing(_ p: LatLng, _ ring: [[Double]]) -> Bool {
        var inside = false
        var j = ring.count - 1
        for i in 0..<ring.count {
            let xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1]
            if (yi > p.lat) != (yj > p.lat) && p.lng < (xj - xi) * (p.lat - yi) / (yj - yi) + xi { inside.toggle() }
            j = i
        }
        return inside
    }

    private static func inPolygon(_ p: LatLng, _ rings: [[[Double]]]) -> Bool {
        guard let outer = rings.first, inRing(p, outer) else { return false }
        return !rings.dropFirst().contains { inRing(p, $0) }
    }

    nonisolated(unsafe) private static var cache: [String: Any] = [:]
    private static let cacheLock = NSLock()

    static func pointInGeometry(_ p: LatLng, _ geojson: String) -> Bool {
        cacheLock.lock()
        var g = cache[geojson] as? [String: Any]
        if g == nil {
            g = (try? JSONSerialization.jsonObject(with: Data(geojson.utf8))) as? [String: Any]
            if cache.count > 500 { cache.removeAll() }
            cache[geojson] = g
        }
        cacheLock.unlock()
        guard let geom = g, let type = geom["type"] as? String else { return false }
        if type == "Polygon", let c = geom["coordinates"] as? [[[Double]]] { return inPolygon(p, c) }
        if type == "MultiPolygon", let c = geom["coordinates"] as? [[[[Double]]]] { return c.contains { inPolygon(p, $0) } }
        return false
    }

    static func isVulnerable(_ h: Household) -> Bool { h.elderly > 0 || h.mobilityImpaired > 0 }

    static func nearestShelter(_ p: LatLng, _ shelters: [PackShelter]) -> NearestShelter? {
        shelters.map { s in NearestShelter(shelter: s, distanceKm: haversineKm(p, LatLng(lat: s.lat, lng: s.lng)), bearingDeg: bearingDeg(p, LatLng(lat: s.lat, lng: s.lng))) }
            .min { $0.distanceKm < $1.distanceKm }
    }

    private static func jsRound(_ v: Double) -> Int64 { Int64((v + 0.5).rounded(.down)) }

    static func evaluate(_ point: LatLng, _ h: Household, _ zones: [PackZone], _ shelters: [PackShelter], now: Int64, cfg: RiskConfig = RiskConfig()) -> RiskState {
        let vulnerable = isVulnerable(h)
        let buffer = vulnerable ? cfg.bufferVulnerableMin : cfg.bufferDefaultMin
        let shelter = nearestShelter(point, shelters)
        var hit: PackZone?
        for z in zones where pointInGeometry(point, z.geojson) {
            if let cur = hit { if z.level > cur.level || (z.level == cur.level && z.impactAt < cur.impactAt) { hit = z } } else { hit = z }
        }
        guard let zone = hit else {
            return RiskState(level: .SAFE, hazard: nil, zoneId: nil, impactAt: nil, etaMin: nil, leaveBy: nil, minutesToLeave: nil, travelMin: nil, bufferMin: buffer, nearestShelter: shelter, reasons: [])
        }
        let eta = jsRound(Double(zone.impactAt - now) / 60_000)
        let travel: Int? = shelter.map { Int(ceil($0.distanceKm * cfg.detourFactor / (vulnerable ? cfg.walkKmhVulnerable : cfg.walkKmhDefault) * 60)) }
        let leaveBy = zone.impactAt - Int64((travel ?? 0) + buffer) * 60_000
        let toLeave = jsRound(Double(leaveBy - now) / 60_000)
        var reasons = ["zone:\(zone.hazard):\(zone.level.rawValue)"]
        if eta <= 0 { reasons.append("impact_now") }
        if vulnerable { reasons.append("household_vulnerable") }
        if h.children > 0 { reasons.append("children") }
        if toLeave <= 0 && eta > 0 { reasons.append("leave_now") }
        if let s = shelter, s.distanceKm > 5 { reasons.append("shelter_far") }
        return RiskState(level: zone.level, hazard: zone.hazard, zoneId: zone.zoneId, impactAt: zone.impactAt, etaMin: eta, leaveBy: leaveBy, minutesToLeave: toLeave, travelMin: travel, bufferMin: buffer, nearestShelter: shelter, reasons: reasons)
    }

    static func isEscalation(_ prev: Level?, _ next: Level) -> Bool { next > (prev ?? .SAFE) }
}
