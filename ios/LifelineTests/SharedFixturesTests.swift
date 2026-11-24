import XCTest
@testable import Lifeline

/// Runs the SAME fixture files as the TypeScript and Kotlin tests: results must match exactly.
final class SharedFixturesTests: XCTestCase {
    private func load(_ name: String) throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: name, withExtension: "json"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    func testPacketVectors() throws {
        for (i, v) in (try load("test-vectors")["vectors"] as! [[String: Any]]).enumerated() {
            let p = v["input"] as! [String: Any]
            let pk = Packet(kind: Character(p["kind"] as! String), lat: p["lat"] as! Double, lng: p["lng"] as! Double, accuracyM: (p["accuracyM"] as? NSNumber)?.doubleValue,
                            createdAt: (p["createdAt"] as? NSNumber)?.int64Value, people: p["people"] as? Int, children: p["children"] as? Int, elderly: p["elderly"] as? Int,
                            mobilityImpaired: p["mobilityImpaired"] as? Int, injured: p["injured"] as? Int, waterLevel: p["waterLevel"] as? Int, situation: p["situation"] as? String, note: p["note"] as? String)
            let enc = PacketCodec.encode(pk)
            XCTAssertEqual(enc, v["encoded"] as? String, "vector \(i)")
            XCTAssertLessThanOrEqual(enc.count, 160)
            let d = try PacketCodec.decode(enc, ref: (pk.createdAt ?? 0) + 3_600_000)
            XCTAssertEqual(d.people, pk.people)
        }
        XCTAssertEqual(PacketCodec.crc8("123456789"), 0xF4)
    }

    func testRiskFixtures() throws {
        let f = try load("test-fixtures")
        let zones = (f["zones"] as! [[String: Any]]).map { PackZone(zoneId: $0["zoneId"] as! String, level: Level(rawValue: $0["level"] as! String)!, hazard: $0["hazard"] as! String, geojson: $0["geojson"] as! String, impactAt: ($0["impactAt"] as! NSNumber).int64Value) }
        let shelters = (f["shelters"] as! [[String: Any]]).map { PackShelter(id: $0["id"] as! String, name: $0["name"] as! String, nameSi: nil, nameTa: nil, lat: $0["lat"] as! Double, lng: $0["lng"] as! Double) }
        for c in f["cases"] as! [[String: Any]] {
            let h = c["household"] as! [String: Int], pt = c["point"] as! [String: Double], e = c["expected"] as! [String: Any], name = c["name"] as! String
            let r = Risk.evaluate(LatLng(lat: pt["lat"]!, lng: pt["lng"]!), Household(people: h["people"]!, children: h["children"]!, elderly: h["elderly"]!, mobilityImpaired: h["mobilityImpaired"]!, pets: h["pets"]!),
                                  zones, shelters, now: (c["now"] as! NSNumber).int64Value)
            XCTAssertEqual(r.level.rawValue, e["level"] as? String, name)
            XCTAssertEqual(r.leaveBy, (e["leaveBy"] as? NSNumber)?.int64Value, name)
            XCTAssertEqual(r.travelMin, e["travelMin"] as? Int, name)
            XCTAssertEqual(r.reasons, e["reasons"] as? [String], name)
        }
    }
}
