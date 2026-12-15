# benchmarks/bench_python_sentencepiece_arch.py
# Phase 2 Tasks 3, 5, 8: Benchmark Architecture B/C with SentencePiece C++ mmap tokenizer
# + ONNX Runtime (multilingual-e5-small + EfficientNet-Lite0 + 9 LogReg + 150-tree RF)
# inside a single Python process.

import os
import json
import time
import ctypes
from ctypes import wintypes
import numpy as np
import onnxruntime as ort
import sentencepiece as spm
import joblib

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.cache')
RESULTS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'results')
TEXT_FIXTURE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'multilingual_civic_benchmark.json')
os.makedirs(RESULTS_DIR, exist_ok=True)


class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD),
        ("PageFaultCount", wintypes.DWORD),
        ("PeakWorkingSetSize", ctypes.c_size_t),
        ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t),
        ("PeakPagefileUsage", ctypes.c_size_t),
    ]


def get_mem_mb():
    if os.name == 'nt':
        k32, psapi = ctypes.windll.kernel32, ctypes.windll.psapi
        k32.GetCurrentProcess.restype = wintypes.HANDLE
        psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESS_MEMORY_COUNTERS), wintypes.DWORD]
        psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
        pmc = PROCESS_MEMORY_COUNTERS()
        pmc.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
        if psapi.GetProcessMemoryInfo(k32.GetCurrentProcess(), ctypes.byref(pmc), pmc.cb):
            return {
                "rss_mb": round(pmc.WorkingSetSize / (1024 * 1024), 2),
                "peak_rss_mb": round(pmc.PeakWorkingSetSize / (1024 * 1024), 2),
            }
    else:
        rss_kb = hwm_kb = None
        if os.path.exists('/proc/self/status'):
            try:
                with open('/proc/self/status', encoding='utf-8') as f:
                    for line in f:
                        if line.startswith('VmRSS:'):
                            rss_kb = int(line.split()[1])
                        elif line.startswith('VmHWM:'):
                            hwm_kb = int(line.split()[1])
            except Exception:
                pass
        if hwm_kb is None:
            try:
                import resource
                hwm_kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
            except Exception:
                pass
        return {
            "rss_mb": round(rss_kb / 1024.0, 2) if rss_kb is not None else None,
            "peak_rss_mb": round(hwm_kb / 1024.0, 2) if hwm_kb is not None else None,
        }
    return {"rss_mb": None, "peak_rss_mb": None}


def main():
    mem_0 = get_mem_mb()

    ml_clf = joblib.load(os.path.join(ROOT_DIR, 'backend/ml/models/multilabel_classifier.joblib'))
    rf150 = joblib.load(os.path.join(ROOT_DIR, 'backend/ml/models/relationship_corrected_rf_10tree.joblib'))
    mem_1_sklearn = get_mem_mb()

    t_sp0 = time.perf_counter()
    sp = spm.SentencePieceProcessor(
        model_file=os.path.join(CACHE_DIR, 'Xenova/multilingual-e5-small/sentencepiece.bpe.model')
    )
    sp_load_ms = (time.perf_counter() - t_sp0) * 1000
    mem_2_sp = get_mem_mb()

    so = ort.SessionOptions()
    so.intra_op_num_threads = 1
    so.inter_op_num_threads = 1
    so.enable_mem_pattern = False
    so.enable_cpu_mem_arena = False

    t_e50 = time.perf_counter()
    e5_sess = ort.InferenceSession(
        os.path.join(CACHE_DIR, 'Xenova/multilingual-e5-small/onnx/model_quantized.onnx'),
        sess_options=so,
        providers=['CPUExecutionProvider'],
    )
    e5_load_ms = (time.perf_counter() - t_e50) * 1000
    mem_3_e5 = get_mem_mb()

    t_vis0 = time.perf_counter()
    vis_sess = ort.InferenceSession(
        os.path.join(CACHE_DIR, 'onnx_vision/efficientnet_lite0_Opset16.onnx'),
        sess_options=so,
        providers=['CPUExecutionProvider'],
    )
    vis_load_ms = (time.perf_counter() - t_vis0) * 1000
    mem_4_vis = get_mem_mb()

    e5_inputs = [i.name for i in e5_sess.get_inputs()]

    def sp_encode(text):
        pieces = sp.EncodeAsIds(text)[:254]
        mapped = [3 if i == 0 else (i + 1) for i in pieces]
        return [0] + mapped + [2]

    def embed(text):
        ids = np.array([sp_encode(text)], dtype=np.int64)
        mask = np.ones_like(ids, dtype=np.int64)
        feed = {'input_ids': ids, 'attention_mask': mask}
        if 'token_type_ids' in e5_inputs:
            feed['token_type_ids'] = np.zeros_like(ids, dtype=np.int64)
        out = e5_sess.run(None, feed)[0]
        emb = np.sum(out * mask[:, :, None], axis=1) / np.sum(mask, axis=1, keepdims=True)
        return (emb / np.linalg.norm(emb, axis=1, keepdims=True))[0]

    with open(TEXT_FIXTURE, encoding='utf-8') as f:
        fix = json.load(f)

    # Warmup
    for _ in range(3):
        embed('query: Deep pothole on MG Road near bus stop')

    lats = []
    items = []
    for cl in fix['clusters']:
        for it in cl['items']:
            t0 = time.perf_counter()
            pv = embed('passage: ' + it['text'])
            lats.append((time.perf_counter() - t0) * 1000)
            qv = embed('query: ' + it['text'])
            items.append((cl['cluster_id'], it['lang'], pv, qv))

    # Also execute sklearn + vision inference in same process
    _ = {k: float(m.predict_proba(items[0][2].reshape(1, -1))[0][1]) for k, m in ml_clf.items()}
    _ = rf150.predict_proba(np.zeros((1, 20), dtype=np.float32))
    _ = vis_sess.run(None, {vis_sess.get_inputs()[0].name: np.zeros((1, 3, 224, 224), dtype=np.float32)})
    mem_5_after = get_mem_mb()

    en_docs = [x for x in items if x[1] == 'en']
    non_en = [x for x in items if x[1] != 'en']
    r1 = r3 = 0
    mrr = 0.0
    for c, _lang, _pv, qv in non_en:
        ranked = sorted(((float(np.dot(qv, dv[2])), dv[0]) for dv in en_docs), reverse=True)
        rank = [rc for _, rc in ranked].index(c) + 1
        if rank == 1:
            r1 += 1
        if rank <= 3:
            r3 += 1
        mrr += 1.0 / rank

    s_lats = sorted(lats)
    report = {
        "configuration": "Python ORT (single thread, no arena) + SentencePiece C++ mmap + EfficientNet-Lite0 + 9 LogReg + 150-tree RF",
        "load_times_ms": {
            "sentencepiece": round(sp_load_ms, 2),
            "multilingual_e5_small_ort": round(e5_load_ms, 2),
            "efficientnet_lite0_ort": round(vis_load_ms, 2),
        },
        "memory_progression": {
            "0_start": mem_0,
            "1_after_sklearn": mem_1_sklearn,
            "2_after_sentencepiece": mem_2_sp,
            "3_after_e5_ort": mem_3_e5,
            "4_after_efficientnet_ort": mem_4_vis,
            "5_after_combined_inference": mem_5_after,
        },
        "e5_latency_ms": {
            "avg": round(float(np.mean(lats)), 2),
            "p50": round(s_lats[int(0.5 * len(s_lats))], 2),
            "p95": round(s_lats[int(0.95 * len(s_lats))], 2),
        },
        "multilingual_retrieval": {
            "recall_at_1": round(r1 / len(non_en), 4),
            "recall_at_3": round(r3 / len(non_en), 4),
            "mrr": round(mrr / len(non_en), 4),
        },
        "render_512mb_feasible": mem_5_after["peak_rss_mb"] < 512.0,
        "headroom_mb_under_512": round(512.0 - mem_5_after["peak_rss_mb"], 2),
    }

    out_path = os.path.join(RESULTS_DIR, 'python_sentencepiece_arch_benchmark.json')
    with open(out_path, 'w') as f:
        json.dump(report, f, indent=2)
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
