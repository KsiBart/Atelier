// FLUX.2 klein 4B one stage at a time, so a phone never holds the whole 4.6 GB model: the text encoder reads the prompt
// and is freed, the transformer runs every image's steps and is freed, then the small VAE decodes the results. The same
// steps as FluxKlein's KleinGenerator.generate, split up. Plain Swift + MLX (no UIKit), so the Mac test harness compiles
// this same file to measure each stage.

import FluxKlein
import Foundation
import MLX
import MLXImageCore

enum KleinPipeline {
    enum Stage: String { case text = "reading the prompt", transformer = "generating", decoder = "finishing" }

    /// Memory each stage needs, from this pipeline's measured peaks (phys_footprint on the Mac, every phone shape, 8 steps,
    /// 4 images: prompt 2.07 GB, steps 3.23 GB, decoder 1.58 GB) × 1.15 (an iPhone measured 15 % above the Mac) plus margin.
    /// Checked before each stage, so the app refuses with a message instead of being killed by iOS.
    static let need: [Stage: UInt64] = [.text: 2_600_000_000, .transformer: 3_900_000_000, .decoder: 2_000_000_000]

    struct Stopped: Error {}

    /// Makes one image per seed. `check(stage)` runs before each stage and may throw (not enough memory);
    /// `onStep(image, step)` reports progress and throws `Stopped` to stop: images whose steps finished are still decoded.
    /// `onImage(image, png)` gets each PNG.
    static func generate(model: URL, prompt: String, width: Int, height: Int, seeds: [UInt64], steps: Int,
                         check: (Stage) throws -> Void,
                         onStep: (Int, Int) throws -> Void,
                         onImage: (Int, Data) throws -> Void) throws {
        try KleinGenerationRequest(prompt: prompt, width: width, height: height, seed: 0, steps: steps).validate()
        MLX.Memory.cacheLimit = 0 // no buffer cache: freed weights go back to the system at once

        try check(.text)
        let encoding = try encode(prompt, model: model)
        MLX.Memory.clearCache()

        try check(.transformer)
        var finished: [MLXArray] = []
        var stopped = false
        do {
            let weights = try KleinTransformerWeights.load(modelDirectory: model)
            weights.materialize()
            let predict = KleinTransformer(weights: weights).compiledPredict()
            let scheduler = try KleinScheduler(steps: steps, height: height, width: width)
            images: for (n, seed) in seeds.enumerated() {
                let initial = try KleinLatent.preparePacked(seed: seed, height: height, width: width)
                var latents = initial.latents
                for t in 0..<steps {
                    let noise = predict(latents, initial.ids, encoding.promptEmbeds, encoding.textIDs, scheduler.timesteps[t])
                    latents = try scheduler.step(noise: noise, timestep: t, latents: latents)
                    eval(latents)
                    do { try onStep(n, t + 1) } catch is Stopped { stopped = true; break images }
                }
                finished.append(latents)
            }
        }
        MLX.Memory.clearCache()

        if !finished.isEmpty {
            try check(.decoder)
            let vae = KleinVAE(weights: try KleinVAEWeights.load(modelDirectory: model))
            for (n, latents) in finished.enumerated() {
                let decoded = try vae.decodePacked(try KleinLatent.unpack(latents, height: height, width: width))
                eval(decoded)
                let pixels = try KleinGenerationPixels.convert(decoded, width: width, height: height)
                eval(pixels)
                try onImage(n, try ImageOutput.encodePNG(pixels: pixels))
            }
        }
        MLX.Memory.clearCache()
        if stopped { throw Stopped() }
    }

    /// Tokenizer and text encoder live only inside this call.
    private static func encode(_ prompt: String, model: URL) throws -> KleinPromptEncoding {
        let tokenizer = try KleinTokenizer.load(modelDirectory: model)
        let encoder = KleinTextEncoder(weights: try KleinTextWeights.load(modelDirectory: model))
        let encoding = try KleinPromptEncoder.encode(KleinTokenizer.tokenize(prompt, with: tokenizer), with: encoder)
        eval(encoding.promptEmbeds, encoding.textIDs)
        return encoding
    }
}
