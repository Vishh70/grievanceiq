# benchmarks/bench_python_ort.py
# Phase 2 Tasks 3, 4, 5: Benchmark ONNX Runtime + Rust tokenizers in Python
# for multilingual text models, lightweight vision models (MobileNetV3-Small, EfficientNet-Lite0),
# and combined process memory under Architecture B and C.

import os
import sys
import json
import time
import ctypes
import subprocess
import urllib.request
from ctypes import wintypes
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer
from PIL import Image

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.cache')
RESULTS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'results')
TEXT_FIXTURE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'multilingual_civic_benchmark.json')
IMG_MANIFEST = os.path.join(CACHE_DIR, 'civic_images', 'manifest.json')
os.makedirs(RESULTS_DIR, exist_ok=True)


class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("cb", ctypes.c_ulong),
        ("PageFaultCount", ctypes.c_ulong),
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
        k32 = ctypes.windll.kernel32
        psapi = ctypes.windll.psapi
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


def stats(samples_ms):
    s = sorted(samples_ms)
    n = len(s)
    avg = sum(s) / n
    def p(q):
        return s[min(n - 1, max(0, int(np.ceil(q * n)) - 1))]
    return {
        "count": n,
        "avg_ms": round(avg, 2),
        "p50_ms": round(p(0.50), 2),
        "p95_ms": round(p(0.95), 2),
        "p99_ms": round(p(0.99), 2),
        "throughput_rps": round(1000.0 / avg, 2) if avg > 0 else 0,
    }


def make_session_options():
    so = ort.SessionOptions()
    so.intra_op_num_threads = 1
    so.inter_op_num_threads = 1
    so.enable_mem_pattern = False
    so.enable_cpu_mem_arena = False
    return so


def mean_pool_norm(last_hidden, attention_mask):
    mask = np.expand_dims(attention_mask, axis=-1).astype(np.float32)
    summed = np.sum(last_hidden * mask, axis=1)
    counts = np.clip(np.sum(mask, axis=1), a_min=1e-9, a_max=None)
    emb = summed / counts
    norm = np.linalg.norm(emb, axis=1, keepdims=True)
    return (emb / np.clip(norm, 1e-9, None))[0]


def run_text_model(model_id):
    model_dir = os.path.join(CACHE_DIR, *model_id.split('/'))
    onnx_path = os.path.join(model_dir, 'onnx', 'model_quantized.onnx')
    tok_path = os.path.join(model_dir, 'tokenizer.json')

    mem_start = get_mem_mb()
    t0 = time.perf_counter()
    tok = Tokenizer.from_file(tok_path)
    tok.enable_truncation(max_length=256)
    mem_tok = get_mem_mb()

    sess = ort.InferenceSession(onnx_path, sess_options=make_session_options(), providers=['CPUExecutionProvider'])
    load_ms = (time.perf_counter() - t0) * 1000
    mem_load = get_mem_mb()

    input_names = [inp.name for inp in sess.get_inputs()]
    prefix_q = 'query: ' if 'e5' in model_id else ''
    prefix_p = 'passage: ' if 'e5' in model_id else ''

    with open(TEXT_FIXTURE, 'r', encoding='utf-8') as f:
        fixture = json.load(f)

    def embed(text):
        enc = tok.encode(text)
        ids = np.array([enc.ids], dtype=np.int64)
        mask = np.array([enc.attention_mask], dtype=np.int64)
        feed = {'input_ids': ids, 'attention_mask': mask}
        if 'token_type_ids' in input_names:
            feed['token_type_ids'] = np.zeros_like(ids, dtype=np.int64)
        out = sess.run(None, feed)[0]
        return mean_pool_norm(out, mask)

    # Warmup
    for _ in range(3):
        embed(prefix_q + 'Deep pothole near bus stop')

    latencies = []
    items = []
    for cl in fixture['clusters']:
        for it in cl['items']:
            t_i0 = time.perf_counter()
            pvec = embed(prefix_p + it['text'])
            latencies.append((time.perf_counter() - t_i0) * 1000)
            qvec = embed(prefix_q + it['text']) if prefix_q != prefix_p else pvec
            items.append({'cluster_id': cl['cluster_id'], 'lang': it['lang'], 'pvec': pvec, 'qvec': qvec})

    en_docs = [x for x in items if x['lang'] == 'en']
    non_en = [x for x in items if x['lang'] != 'en']
    r1 = r3 = 0
    mrr = 0.0
    for q in non_en:
        ranked = sorted(((float(np.dot(q['qvec'], d['pvec'])), d['cluster_id']) for d in en_docs), reverse=True)
        rank = [c for _, c in ranked].index(q['cluster_id']) + 1
        if rank == 1:
            r1 += 1
        if rank <= 3:
            r3 += 1
        mrr += 1.0 / rank

    mem_end = get_mem_mb()
    return {
        'runtime': 'python_onnxruntime_single_thread_no_arena',
        'model_id': model_id,
        'artifact_size_mb': round(os.path.getsize(onnx_path) / (1024 * 1024), 2),
        'load_time_ms': round(load_ms, 2),
        'mem_start': mem_start,
        'mem_after_tokenizer': mem_tok,
        'mem_after_load': mem_load,
        'mem_end': mem_end,
        'latency': stats(latencies),
        'recall_at_1': round(r1 / len(non_en), 4),
        'recall_at_3': round(r3 / len(non_en), 4),
        'mrr': round(mrr / len(non_en), 4),
    }


def download_if_needed(url, dest):
    if os.path.exists(dest) and os.path.getsize(dest) > 1000:
        return dest
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    urllib.request.urlretrieve(url, dest)
    return dest


def run_vision_model(spec):
    model_path = download_if_needed(spec['url'], os.path.join(CACHE_DIR, 'onnx_vision', spec['filename']))
    with open(IMG_MANIFEST, 'r', encoding='utf-8') as f:
        manifest = json.load(f)

    mem_start = get_mem_mb()
    t0 = time.perf_counter()
    sess = ort.InferenceSession(model_path, sess_options=make_session_options(), providers=['CPUExecutionProvider'])
    load_ms = (time.perf_counter() - t0) * 1000
    mem_load = get_mem_mb()

    inp = sess.get_inputs()[0]
    out_name = sess.get_outputs()[0].name
    mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
    std = np.array([0.229, 0.224, 0.225], dtype=np.float32)

    def preproc(img_path):
        im = Image.open(img_path).convert('RGB').resize((224, 224), Image.BILINEAR)
        arr = (np.asarray(im, dtype=np.float32) / 255.0 - mean) / std
        if spec['layout'] == 'NCHW':
            arr = np.transpose(arr, (2, 0, 1))
        return np.expand_dims(arr, axis=0).astype(np.float32)

    # Warmup
    w_x = preproc(manifest['records'][0]['orig'])
    sess.run([out_name], {inp.name: w_x})

    pre_lat, inf_lat = [], []
    embs = {}
    for rec in manifest['records']:
        cat = rec['category']
        embs[cat] = {}
        for var in ['orig', 'resized', 'compressed', 'cropped', 'distinct_same_cat']:
            t0 = time.perf_counter()
            x = preproc(rec[var])
            t1 = time.perf_counter()
            y = sess.run([out_name], {inp.name: x})[0][0]
            t2 = time.perf_counter()
            pre_lat.append((t1 - t0) * 1000)
            inf_lat.append((t2 - t1) * 1000)
            norm = np.linalg.norm(y) or 1.0
            embs[cat][var] = y / norm

    sim_res, sim_cmp, sim_crp, sim_dist, sim_diff = [], [], [], [], []
    cats = [r['category'] for r in manifest['records']]
    for i, ci in enumerate(cats):
        b = embs[ci]['orig']
        sim_res.append(float(np.dot(b, embs[ci]['resized'])))
        sim_cmp.append(float(np.dot(b, embs[ci]['compressed'])))
        sim_crp.append(float(np.dot(b, embs[ci]['cropped'])))
        sim_dist.append(float(np.dot(b, embs[ci]['distinct_same_cat'])))
        for j in range(i + 1, len(cats)):
            sim_diff.append(float(np.dot(b, embs[cats[j]]['orig'])))

    mem_end = get_mem_mb()
    return {
        'runtime': 'python_onnxruntime_single_thread_no_arena',
        'model_id': spec['id'],
        'license': spec['license'],
        'model_size_mb': round(os.path.getsize(model_path) / (1024 * 1024), 2),
        'input_shape': inp.shape,
        'output_dim': int(len(embs[cats[0]]['orig'])),
        'load_time_ms': round(load_ms, 2),
        'mem_start': mem_start,
        'mem_after_load': mem_load,
        'mem_end': mem_end,
        'preprocessing_latency': stats(pre_lat),
        'inference_latency': stats(inf_lat),
        'similarity_evaluation': {
            'mean_sim_resized': round(float(np.mean(sim_res)), 4),
            'mean_sim_compressed': round(float(np.mean(sim_cmp)), 4),
            'mean_sim_cropped': round(float(np.mean(sim_crp)), 4),
            'mean_sim_distinct_same_cat': round(float(np.mean(sim_dist)), 4),
            'mean_sim_diff_cat': round(float(np.mean(sim_diff)), 4),
            'same_cat_vs_diff_cat_margin': round(float(np.mean(sim_dist) - np.mean(sim_diff)), 4),
        },
    }


def run_combined_python_service(text_model_id, vision_spec):
    # Architecture B/C simulation inside a single Python process:
    # Flask + joblib + 9 LogReg + 150-tree RF + Multilingual ONNX + MobileNetV3-Small ONNX
    import flask
    import joblib
    models_dir = os.path.join(ROOT_DIR, 'backend', 'ml', 'models')
    mem0 = get_mem_mb()

    ml_clf = joblib.load(os.path.join(models_dir, 'multilabel_classifier.joblib'))
    rf150 = joblib.load(os.path.join(models_dir, 'relationship_corrected_rf_10tree.joblib'))
    mem_sklearn = get_mem_mb()

    t_dir = os.path.join(CACHE_DIR, *text_model_id.split('/'))
    tok = Tokenizer.from_file(os.path.join(t_dir, 'tokenizer.json'))
    text_sess = ort.InferenceSession(os.path.join(t_dir, 'onnx', 'model_quantized.onnx'), sess_options=make_session_options(), providers=['CPUExecutionProvider'])
    mem_text = get_mem_mb()

    v_path = download_if_needed(vision_spec['url'], os.path.join(CACHE_DIR, 'onnx_vision', vision_spec['filename']))
    vis_sess = ort.InferenceSession(v_path, sess_options=make_session_options(), providers=['CPUExecutionProvider'])
    mem_both = get_mem_mb()

    # Run end-to-end sample inference across all models
    enc = tok.encode('query: Deep pothole on MG Road near bus stop')
    ids = np.array([enc.ids], dtype=np.int64)
    mask = np.array([enc.attention_mask], dtype=np.int64)
    feed = {'input_ids': ids, 'attention_mask': mask}
    if 'token_type_ids' in [i.name for i in text_sess.get_inputs()]:
        feed['token_type_ids'] = np.zeros_like(ids, dtype=np.int64)
    emb = mean_pool_norm(text_sess.run(None, feed)[0], mask).reshape(1, -1)
    _ = {k: float(m.predict_proba(emb)[0][1]) for k, m in ml_clf.items()}
    _ = rf150.predict_proba(np.zeros((1, 20), dtype=np.float32))
    _ = vis_sess.run(None, {vis_sess.get_inputs()[0].name: np.zeros((1, 3, 224, 224), dtype=np.float32)})
    mem_after_infer = get_mem_mb()

    return {
        'text_model': text_model_id,
        'vision_model': vision_spec['id'],
        'mem_start': mem0,
        'mem_after_sklearn_models': mem_sklearn,
        'mem_after_text_ort': mem_text,
        'mem_after_vision_ort': mem_both,
        'mem_after_combined_inference': mem_after_infer,
    }


SPECS = {
    'mobilenetv3': {
        'id': 'onnx-community/mobilenetv3_small_100.lamb_in1k (quantized int8)',
        'license': 'Apache-2.0',
        'filename': 'mobilenetv3_small_quantized.onnx',
        'url': 'https://huggingface.co/onnx-community/mobilenetv3_small_100.lamb_in1k/resolve/main/onnx/model_quantized.onnx',
        'layout': 'NCHW',
    },
    'efficientnet_lite0': {
        'id': 'onnxmodelzoo/efficientnet_lite0_Opset16',
        'license': 'Apache-2.0',
        'filename': 'efficientnet_lite0_Opset16.onnx',
        'url': 'https://huggingface.co/onnxmodelzoo/efficientnet_lite0_Opset16/resolve/main/efficientnet_lite0_Opset16.onnx',
        'layout': 'NCHW',
    },
}


def main():
    if len(sys.argv) >= 3 and sys.argv[1] == '--single-text':
        print(json.dumps(run_text_model(sys.argv[2])))
        return
    if len(sys.argv) >= 3 and sys.argv[1] == '--single-vision':
        print(json.dumps(run_vision_model(SPECS[sys.argv[2]])))
        return
    if len(sys.argv) >= 3 and sys.argv[1] == '--combined':
        print(json.dumps(run_combined_python_service(sys.argv[2], SPECS['mobilenetv3'])))
        return

    results = {'text_ort': [], 'vision_ort': [], 'combined_python_arch': []}
    for mid in ['Xenova/all-MiniLM-L6-v2', 'Xenova/paraphrase-multilingual-MiniLM-L12-v2', 'Xenova/multilingual-e5-small']:
        out = subprocess.check_output([sys.executable, __file__, '--single-text', mid], text=True)
        results['text_ort'].append(json.loads(out.strip().splitlines()[-1]))
    for vkey in ['mobilenetv3', 'efficientnet_lite0']:
        out = subprocess.check_output([sys.executable, __file__, '--single-vision', vkey], text=True)
        results['vision_ort'].append(json.loads(out.strip().splitlines()[-1]))
    for mid in ['Xenova/all-MiniLM-L6-v2', 'Xenova/paraphrase-multilingual-MiniLM-L12-v2', 'Xenova/multilingual-e5-small']:
        out = subprocess.check_output([sys.executable, __file__, '--combined', mid], text=True)
        results['combined_python_arch'].append(json.loads(out.strip().splitlines()[-1]))

    out_path = os.path.join(RESULTS_DIR, 'python_ort_architecture_benchmark.json')
    with open(out_path, 'w') as f:
        json.dump(results, f, indent=2)
    print(json.dumps(results, indent=2))


if __name__ == '__main__':
    main()
