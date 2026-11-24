import Foundation
import UIKit
import FirebaseAILogic
import FirebaseAuth
import FirebaseFirestore
import FirebaseRemoteConfig
#if canImport(FoundationModels)
import FoundationModels
#endif

/// Firebase AI Logic hybrid inference on iOS.
/// On device: Apple Foundation Models (`SystemLanguageModel`). Cloud: Gemini through Firebase AI Logic —
/// as a Foundation Models `LanguageModel` (`geminiLanguageModel`, iOS 27+) so both paths share one
/// `LanguageModelSession` API, or `GenerativeModel` for images / older iOS.
/// Same contract as Android + web: prompts & schemas from Remote Config, single-turn (a new session per
/// request), JSON validated/repaired in code (on-device structured output is prompted, not constrained).
enum Source: String { case on_device, cloud, rules }

struct AiResult { var json: [String: Any]; var source: Source; var latencyMs: Int; var model: String }

enum AITask: String, CaseIterable {
    case d1, d2, d3, d4, d5
    var prompt: String { ["d1": "d1_sos", "d2": "d2_photo", "d3": "d3_note", "d4": "d4_risk", "d5": "d5_guidance"][rawValue]! }
    var schema: String { ["d1": "SosFields", "d2": "PhotoReading", "d3": "NoteShort", "d4": "RiskExplanation", "d5": "GuidanceSelection"][rawValue]! }
}

enum Mode: String { case PREFER_ON_DEVICE, ONLY_ON_DEVICE, PREFER_IN_CLOUD, ONLY_IN_CLOUD }

@MainActor
final class HybridAI {
    let assets: SharedAssets
    init(assets: SharedAssets) { self.assets = assets }

    private var rc: RemoteConfig { RemoteConfig.remoteConfig() }
    private var cloudModelName: String { rc.configValue(forKey: "cloud_model").stringValue.nonEmpty ?? "gemini-3.5-flash-lite" }

    func prompt(_ t: AITask) -> String { rc.configValue(forKey: "prompt_\(t.prompt)").stringValue.nonEmpty ?? assets.prompts[t.prompt] as? String ?? "" }

    func mode(_ t: AITask) -> Mode {
        // iOS has no on-device image input → D2 prefers cloud (Remote Config mode_d2_ios).
        let key = t == .d2 ? "mode_d2_ios" : "mode_\(t.rawValue)"
        return Mode(rawValue: rc.configValue(forKey: key).stringValue) ?? (t == .d2 ? .PREFER_IN_CLOUD : .PREFER_ON_DEVICE)
    }

    var deviceAvailable: Bool {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) { if case .available = SystemLanguageModel.default.availability { return true } }
        #endif
        return false
    }

    var deviceStatusText: String {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            switch SystemLanguageModel.default.availability {
            case .available: return "Apple on-device model: ready ✓"
            case .unavailable(let r): return "Apple on-device model unavailable (\(r)). Enable Apple Intelligence in Settings; Lifeline uses the cloud + quick form meanwhile."
            @unknown default: return "Apple on-device model: unknown"
            }
        }
        #endif
        return "On-device model needs iOS 26+ with Apple Intelligence."
    }

    private let jsonInstructions = "You are part of an emergency app. Reply with ONLY one JSON object, no prose, no markdown."

    private func onDevice(_ text: String) async throws -> String {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *), deviceAvailable {
            let session = LanguageModelSession(model: SystemLanguageModel.default, instructions: jsonInstructions)
            return try await session.respond(to: text, options: GenerationOptions(temperature: 0.1, maximumResponseTokens: 256)).content
        }
        #endif
        throw NSError(domain: "Lifeline", code: 1, userInfo: [NSLocalizedDescriptionKey: "on-device model unavailable"])
    }

    private func inCloud(_ text: String, image: UIImage?) async throws -> String {
        let ai = FirebaseAI.firebaseAI(backend: .googleAI())
        #if canImport(GeminiLanguageModel)
        if image == nil, #available(iOS 27.0, *) {
            let session = LanguageModelSession(model: ai.geminiLanguageModel(name: cloudModelName), instructions: jsonInstructions)
            return try await session.respond(to: text).content
        }
        #endif
        let model = ai.generativeModel(modelName: cloudModelName, generationConfig: GenerationConfig(temperature: 0.1, responseMIMEType: "application/json"))
        if let img = image { return try await model.generateContent(img, text).text ?? "" }
        return try await model.generateContent(text).text ?? ""
    }

    /// Run one task. nil → every path failed; caller uses the deterministic fallback (tap form / bundled text).
    func run(_ task: AITask, context: Any? = nil, input: String? = nil, lang: String? = nil, image: UIImage? = nil, mode override: Mode? = nil) async -> AiResult? {
        let text = Contract.render(prompt(task), context: context, input: input, lang: lang)
        let mode = override ?? mode(task)
        let order: [Source] = {
            switch mode {
            case .ONLY_ON_DEVICE: return image == nil ? [.on_device] : []
            case .ONLY_IN_CLOUD: return [.cloud]
            case .PREFER_IN_CLOUD: return image == nil ? [.cloud, .on_device] : [.cloud]
            case .PREFER_ON_DEVICE: return image == nil ? [.on_device, .cloud] : [.cloud]
            }
        }()
        let t0 = Date()
        var result: AiResult?
        for src in order where result == nil {
            // Up to 2 tries per path: on-device output is prompted JSON, so repair can fail once.
            for _ in 0..<2 where result == nil {
                do {
                    let raw = src == .on_device ? try await onDevice(text) : try await inCloud(text, image: image)
                    if let json = Contract.parseJsonLoose(raw) {
                        result = AiResult(json: json, source: src, latencyMs: Int(Date().timeIntervalSince(t0) * 1000),
                                          model: src == .on_device ? "apple-foundation-models" : cloudModelName)
                    }
                } catch { break }
            }
        }
        telemetry(task, result, mode, ms: Int(Date().timeIntervalSince(t0) * 1000))
        return result
    }

    private func telemetry(_ t: AITask, _ r: AiResult?, _ m: Mode, ms: Int) {
        guard Auth.auth().currentUser != nil else { return }
        Firestore.firestore().collection("aiTelemetry").addDocument(data: [
            "platform": "ios", "task": t.rawValue, "extractedBy": (r?.source ?? .rules).rawValue, "model": r?.model ?? "",
            "latencyMs": ms, "ok": r != nil, "at": Int64(Date().timeIntervalSince1970 * 1000), "mode": m.rawValue,
        ])
    }
}

extension String { var nonEmpty: String? { isEmpty ? nil : self } }
