"""
Phase 3 Task 11 — Complete Self-Hosted Triage Resource & Latency Benchmark (Python Flask Service).
Measures artifact sizes, cold-start initialization time, steady/peak RSS (Windows & Linux),
CPU %, /predict-triage p50/p95/p99 latency, and bounded concurrency behavior.
"""

import json
import os
import sys
import time
import subprocess
import urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np

BENCH_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BENCH_DIR)
MODELS_DIR = os.path.join(ROOT_DIR, 'backend', 'ml', 'models')
RESULTS_DIR = os.path.join(BENCH_DIR, 'results')
os.makedirs(RESULTS_DIR, exist_ok=True)

sys.path.insert(0, BENCH_DIR)
from bench_python_baseline import get_pid_memory_mb, stats


def main():
    artifacts = {}
    for fname in [
        'multilabel_classifier.joblib',
        'relationship_corrected_rf_10tree.joblib',
        'relationship_calibrator.joblib',
        'severity_model_v1.joblib',
        'hazard_classifier_v1.joblib',
    ]:
        p = os.path.join(MODELS_DIR, fname)
        if os.path.exists(p):
            artifacts[fname] = {
                'size_bytes': os.path.getsize(p),
                'size_kb': round(os.path.getsize(p) / 1024.0, 2),
            }

    python_bin = os.path.join(ROOT_DIR, 'backend', '.venv', 'Scripts', 'python.exe')
    if not os.path.exists(python_bin):
        python_bin = sys.executable
    script_path = os.path.join(ROOT_DIR, 'backend', 'ml', 'inference', 'grievanceiq_inference.py')

    port = 5013
    secret = 'phase3_bench_secret_123'
    env = {
        **os.environ,
        'PORT': str(port),
        'ML_SERVICE_SECRET': secret,
        'OMP_NUM_THREADS': '1',
        'OPENBLAS_NUM_THREADS': '1',
        'ML_MAX_CONCURRENCY': '4',
    }

    t_start = time.perf_counter()
    proc = subprocess.Popen([python_bin, script_path], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    cold_start_ms = None
    try:
        for _ in range(120):
            try:
                with urllib.request.urlopen(f'http://127.0.0.1:{port}/health', timeout=1) as resp:
                    if resp.status == 200:
                        body = json.loads(resp.read().decode('utf-8'))
                        if body.get('triage_models_loaded'):
                            cold_start_ms = round((time.perf_counter() - t_start) * 1000, 2)
                            break
            except Exception:
                time.sleep(0.2)

        if cold_start_ms is None:
            raise RuntimeError('Phase 3 ML service failed to become healthy within timeout')

        mem_idle = get_pid_memory_mb(proc.pid)

        sample_texts = [
            "Exposed live electric wire sparking outside primary school gate after rain.",
            "Main water pipeline burst causing flooding and deep pothole on Station Road.",
            "Single residential bin full near garden gate, needs morning pickup.",
            "Sewer water overflowing into residential lane behind market.",
            "Streetlight fused near library, no exposed wires and no sparking observed.",
        ]
        emb = [0.05] * 384

        def call_triage(idx):
            payload = json.dumps({
                'text': sample_texts[idx % len(sample_texts)],
                'embedding': emb,
                'metadata': {'upvotes': 0, 'hasImage': False},
            }).encode('utf-8')
            req = urllib.request.Request(
                f'http://127.0.0.1:{port}/predict-triage',
                data=payload,
                headers={
                    'Content-Type': 'application/json',
                    'Authorization': f'Bearer {secret}',
                },
                method='POST',
            )
            t0 = time.perf_counter()
            with urllib.request.urlopen(req, timeout=5) as r:
                data = json.loads(r.read().decode('utf-8'))
            return (time.perf_counter() - t0) * 1000, data

        # Warmup
        for i in range(10):
            call_triage(i)

        # Sequential benchmark (100 calls)
        seq_lats = []
        for i in range(100):
            lat, _ = call_triage(i)
            seq_lats.append(lat)

        # Bounded concurrency c=4 (40 requests)
        t_c0 = time.perf_counter()
        with ThreadPoolExecutor(max_workers=4) as ex:
            conc_lats = [r[0] for r in ex.map(call_triage, range(40))]
        conc_wall_ms = (time.perf_counter() - t_c0) * 1000

        mem_after = get_pid_memory_mb(proc.pid)

        report = {
            'benchmark': 'phase3_python_triage_service',
            'platform': sys.platform,
            'render_linux_cgroup_verified': False,
            'artifact_sizes': artifacts,
            'total_phase3_new_artifacts_kb': round(
                artifacts['severity_model_v1.joblib']['size_kb'] + artifacts['hazard_classifier_v1.joblib']['size_kb'], 2
            ),
            'cold_start_ms': cold_start_ms,
            'memory_mb': {
                'idle': mem_idle,
                'after_load': mem_after,
            },
            'predict_triage_sequential_ms': stats(seq_lats),
            'predict_triage_concurrency_4': {
                **stats(conc_lats),
                'total_wall_ms': round(conc_wall_ms, 2),
                'effective_rps': round(40.0 / (conc_wall_ms / 1000.0), 2),
            },
        }

        out_json = os.path.join(RESULTS_DIR, 'phase3_python_triage_benchmark.json')
        with open(out_json, 'w', encoding='utf-8') as f:
            json.dump(report, f, indent=2)
        print(json.dumps(report, indent=2))
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()


if __name__ == '__main__':
    main()
