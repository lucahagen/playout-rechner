// Erkennungsmodelle für den Hintersetzer-Tab. Läuft komplett lokal im Browser.
// Die Modelle werden beim ersten Mal von Hugging Face geladen und danach vom Browser zwischengespeichert.
// Es werden keine Bilder, Videos oder Töne irgendwohin geschickt.
import { env, pipeline, AutoProcessor, CLIPVisionModelWithProjection, RawImage } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1";

env.allowLocalModels = false;
env.useBrowserCache = true;

const CLIP_ID = "Xenova/clip-vit-base-patch32";
let device = "wasm";
let f16 = false;
let clip = null, proc = null, asr = null, asrModel = "";

const post = (m, t) => self.postMessage(m, t || []);
const prog = (what) => (p) => {
  if (p && p.status === "progress" && p.total) post({ type: "progress", what, file: p.file, loaded: p.loaded, total: p.total });
};

async function pickDevice() {
  try {
    if (self.navigator && navigator.gpu) {
      const a = await navigator.gpu.requestAdapter();
      if (a) { f16 = a.features.has("shader-f16"); return "webgpu"; }
    }
  } catch (_) {}
  return "wasm";
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === "init") {
      device = m.force || (await pickDevice());
      post({ type: "device", device, f16, id: m.id });
    } else if (m.type === "clip-init") {
      if (!clip) {
        proc = await AutoProcessor.from_pretrained(CLIP_ID, { progress_callback: prog("clip") });
        clip = await CLIPVisionModelWithProjection.from_pretrained(CLIP_ID, {
          device, dtype: device === "webgpu" ? (f16 ? "fp16" : "fp32") : "q8", progress_callback: prog("clip"),
        });
      }
      post({ type: "ready", what: "clip", id: m.id });
    } else if (m.type === "clip") {
      const img = new RawImage(m.data, m.w, m.h, 4).rgb();
      const inputs = await proc(img);
      const { image_embeds } = await clip(inputs);
      const v = Float32Array.from(image_embeds.data);
      let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1;
      for (let i = 0; i < v.length; i++) v[i] /= n;
      post({ type: "clip", id: m.id, emb: v }, [v.buffer]);
    } else if (m.type === "asr-init") {
      if (!asr || asrModel !== m.model) {
        asr = await pipeline("automatic-speech-recognition", m.model, {
          device,
          dtype: device === "webgpu"
            ? { encoder_model: f16 ? "fp16" : "fp32", decoder_model_merged: "q4" }
            : { encoder_model: "q8", decoder_model_merged: "q8" },
          progress_callback: prog("asr"),
        });
        asrModel = m.model;
      }
      post({ type: "ready", what: "asr", id: m.id });
    } else if (m.type === "asr") {
      const r = await asr(m.audio, { language: "german", task: "transcribe", return_timestamps: true, chunk_length_s: 30 });
      const chunks = (r.chunks || []).map((c) => ({ a: c.timestamp[0] ?? 0, b: c.timestamp[1] ?? (c.timestamp[0] ?? 0) + 2, text: c.text }));
      post({ type: "asr", id: m.id, chunks, text: r.text || "" });
    }
  } catch (err) {
    post({ type: "error", id: m.id, what: m.type, message: String((err && err.message) || err) });
  }
};
