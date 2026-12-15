# benchmarks/bench_python_baseline.py
# Phase 2 Task 2: Reproducible benchmark for Python Flask ML service,
# 9 Logistic Regression models, 150-tree RF, historical 10-tree RF, and Platt calibrator.

import os
import sys
import time
import json
import ctypes
import subprocess
import urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np
import joblib

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BACKEND_DIR = os.path.join(ROOT_DIR, 'backend')
ML_DIR = os.path.join(BACKEND_DIR, 'ml')
MODELS_DIR = os.path.join(ML_DIR, 'models')
RESULTS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'results')
os.makedirs(RESULTS_DIR, exist_ok=True)

CONSTRAINED = '--constrained' in sys.argv
ITERATIONS = int(os.environ.get('BENCH_ITERS', '200'))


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


def get_memory_mb():
    if os.name == 'nt':
        from ctypes import wintypes
        kernel32 = ctypes.windll.kernel32
        psapi = ctypes.windll.psapi
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESS_MEMORY_COUNTERS), wintypes.DWORD]
        psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
        pmc = PROCESS_MEMORY_COUNTERS()
        pmc.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
        handle = kernel32.GetCurrentProcess()
        if psapi.GetProcessMemoryInfo(handle, ctypes.byref(pmc), pmc.cb):
            return {
                "rss_mb": round(pmc.WorkingSetSize / (1024 * 1024), 2),
                "peak_rss_mb": round(pmc.PeakWorkingSetSize / (1024 * 1024), 2),
            }
    else:
        return _get_posix_proc_memory_mb('self')
    return {"rss_mb": None, "peak_rss_mb": None}


def _get_posix_proc_memory_mb(pid_str='self'):
    rss_kb = None
    hwm_kb = None
    status_path = f'/proc/{pid_str}/status'
    if os.path.exists(status_path):
        try:
            with open(status_path, encoding='utf-8') as f:
                for line in f:
                    if line.startswith('VmRSS:'):
                        rss_kb = int(line.split()[1])
                    elif line.startswith('VmHWM:'):
                        hwm_kb = int(line.split()[1])
        except Exception:
            pass
    if hwm_kb is None and pid_str == 'self':
        try:
            import resource
            # On Linux ru_maxrss is in KB
            hwm_kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        except Exception:
            pass
    return {
        "rss_mb": round(rss_kb / 1024.0, 2) if rss_kb is not None else None,
        "peak_rss_mb": round(hwm_kb / 1024.0, 2) if hwm_kb is not None else None,
    }


def get_pid_memory_mb(pid):
    if os.name == 'nt':
        from ctypes import wintypes
        kernel32 = ctypes.windll.kernel32
        psapi = ctypes.windll.psapi
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESS_MEMORY_COUNTERS), wintypes.DWORD]
        psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
        # On Windows .venv python.exe spawns the base python.exe child; query process tree via powershell Get-CimInstance
        try:
            ps_cmd = (
                f"$p = Get-CimInstance Win32_Process | Where-Object {{ $_.ProcessId -eq {pid} -or $_.ParentProcessId -eq {pid} }}; "
                "$ws = ($p | Measure-Object WorkingSetSize -Sum).Sum; "
                "$gp = Get-Process -Id ($p.ProcessId) -ErrorAction SilentlyContinue; "
                "$pk = ($gp | Measure-Object PeakWorkingSet64 -Sum).Sum; "
                "Write-Output \"$ws,$pk\""
            )
            out = subprocess.check_output(['powershell', '-NoProfile', '-Command', ps_cmd], text=True, timeout=5).strip()
            ws_str, pk_str = out.split(',')
            return {
                "rss_mb": round(float(ws_str) / (1024 * 1024), 2),
                "peak_rss_mb": round(float(pk_str) / (1024 * 1024), 2),
            }
        except Exception:
            pass
    else:
        return _get_posix_proc_memory_mb(str(pid))
    return {"rss_mb": None, "peak_rss_mb": None}


def stats(samples_ms):
    s = sorted(samples_ms)
    n = len(s)
    avg = sum(s) / n
    def p(q):
        idx = min(n - 1, max(0, int(np.ceil(q * n)) - 1))
        return s[idx]
    return {
        "count": n,
        "avg_ms": round(avg, 4),
        "min_ms": round(s[0], 4),
        "p50_ms": round(p(0.50), 4),
        "p95_ms": round(p(0.95), 4),
        "p99_ms": round(p(0.99), 4),
        "max_ms": round(s[-1], 4),
        "throughput_rps": round(1000.0 / avg, 2) if avg > 0 else 0,
    }


def main():
    mode = 'constrained' if CONSTRAINED else 'local'
    mem_start = get_memory_mb()

    # 1. File sizes & load times
    multilabel_path = os.path.join(MODELS_DIR, 'multilabel_classifier.joblib')
    rf150_path = os.path.join(MODELS_DIR, 'relationship_corrected_rf_10tree.joblib')
    rf10_path = os.path.join(ROOT_DIR, 'docs/evaluation/relationship_corrected_experiment/relationship_corrected_rf_10tree.joblib')
    cal_path = os.path.join(MODELS_DIR, 'relationship_calibrator.joblib')

    t0 = time.perf_counter()
    ml_clf = joblib.load(multilabel_path)
    ml_load_ms = (time.perf_counter() - t0) * 1000
    mem_after_ml = get_memory_mb()

    t0 = time.perf_counter()
    rf150 = joblib.load(rf150_path)
    rf150_load_ms = (time.perf_counter() - t0) * 1000
    mem_after_rf150 = get_memory_mb()

    t0 = time.perf_counter()
    rf10 = joblib.load(rf10_path)
    rf10_load_ms = (time.perf_counter() - t0) * 1000

    t0 = time.perf_counter()
    calibrators = joblib.load(cal_path)
    cal_load_ms = (time.perf_counter() - t0) * 1000

    rng = np.random.RandomState(42)
    X_emb = rng.randn(1, 384).astype(np.float32)
    X_emb /= np.linalg.norm(X_emb)
    X_emb_batch16 = rng.randn(16, 384).astype(np.float32)
    X_rel = np.array([[0.82, 0.90, 0.85, 0.84, 1.0, 1.0, 1,0,0,0,0,0,0, 1,0,0,0,0,0,0]], dtype=np.float32)

    # Warmup
    for _ in range(10):
        for m in ml_clf.values():
            m.predict_proba(X_emb)
        rf150.predict_proba(X_rel)
        rf10.predict_proba(X_rel)

    # 2. Benchmark 9 Logistic Regression models (single)
    lr_times = []
    cpu_t0 = time.process_time()
    wall_t0 = time.perf_counter()
    for _ in range(ITERATIONS):
        t0 = time.perf_counter()
        _ = {k: float(m.predict_proba(X_emb)[0][1]) for k, m in ml_clf.items()}
        lr_times.append((time.perf_counter() - t0) * 1000)
    lr_cpu_pct = round(((time.process_time() - cpu_t0) / (time.perf_counter() - wall_t0)) * 100, 2)

    # Batch=16
    lr_batch_times = []
    for _ in range(50):
        t0 = time.perf_counter()
        _ = {k: m.predict_proba(X_emb_batch16)[:, 1] for k, m in ml_clf.items()}
        lr_batch_times.append((time.perf_counter() - t0) * 1000)

    # 3. Benchmark 150-tree RF
    rf150_times = []
    for _ in range(ITERATIONS):
        t0 = time.perf_counter()
        _ = rf150.predict_proba(X_rel)[0]
        rf150_times.append((time.perf_counter() - t0) * 1000)

    # 4. Benchmark 10-tree RF
    rf10_times = []
    for _ in range(ITERATIONS):
        t0 = time.perf_counter()
        _ = rf10.predict_proba(X_rel)[0]
        rf10_times.append((time.perf_counter() - t0) * 1000)

    # 5. Benchmark Platt Calibrator
    cal_times = []
    p_in = np.array([[0.85]], dtype=np.float32)
    for _ in range(ITERATIONS):
        t0 = time.perf_counter()
        _ = float(calibrators['Duplicate'].predict_proba(p_in)[0][1])
        cal_times.append((time.perf_counter() - t0) * 1000)

    mem_inproc_end = get_memory_mb()

    # 6. Benchmark Live Flask ML Subprocess (cold start, RSS, HTTP concurrency)
    env = os.environ.copy()
    env['PORT'] = '5019'
    env['ML_SERVICE_SECRET'] = 'bench_secret'
    if CONSTRAINED:
        env['OMP_NUM_THREADS'] = '1'
        env['OPENBLAS_NUM_THREADS'] = '1'
        env['MKL_NUM_THREADS'] = '1'

    script_path = os.path.join(ML_DIR, 'inference', 'grievanceiq_inference.py')
    t_spawn = time.perf_counter()
    proc = subprocess.Popen(
        [sys.executable, script_path],
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    cold_start_ms = None
    try:
        while (time.perf_counter() - t_spawn) < 20.0:
            try:
                with urllib.request.urlopen('http://127.0.0.1:5019/health', timeout=1) as resp:
                    if resp.status == 200:
                        cold_start_ms = round((time.perf_counter() - t_spawn) * 1000, 2)
                        break
            except Exception:
                time.sleep(0.05)

        if cold_start_ms is None:
            raise RuntimeError("Flask ML service failed to become healthy within 20s")

        flask_mem_idle = get_pid_memory_mb(proc.pid)

        def post_json(endpoint, payload):
            req = urllib.request.Request(
                f'http://127.0.0.1:5019{endpoint}',
                data=json.dumps(payload).encode('utf-8'),
                headers={'Content-Type': 'application/json', 'Authorization': 'Bearer bench_secret'},
                method='POST',
            )
            t0 = time.perf_counter()
            with urllib.request.urlopen(req, timeout=10) as r:
                _ = r.read()
            return (time.perf_counter() - t0) * 1000

        emb_payload = {'embedding': X_emb[0].tolist()}
        rel_payload = {'features': X_rel[0].tolist()}

        # Warmup
        for _ in range(5):
            post_json('/predict', emb_payload)
            post_json('/predict-relationship', rel_payload)

        http_predict_times = [post_json('/predict', emb_payload) for _ in range(50)]
        http_rel_times = [post_json('/predict-relationship', rel_payload) for _ in range(50)]

        # Bounded concurrency on /predict-relationship
        http_concurrency = {}
        for c in [1, 2, 4, 8]:
            t0 = time.perf_counter()
            with ThreadPoolExecutor(max_workers=c) as ex:
                lat_c = list(ex.map(lambda _: post_json('/predict-relationship', rel_payload), range(c * 4)))
            wall_ms = (time.perf_counter() - t0) * 1000
            http_concurrency[f'concurrency_{c}'] = {
                'requests': c * 4,
                'wall_ms': round(wall_ms, 2),
                'avg_ms': round(sum(lat_c) / len(lat_c), 2),
                'p95_ms': stats(lat_c)['p95_ms'],
                'effective_rps': round((c * 4 * 1000.0) / wall_ms, 2),
            }

        flask_mem_after = get_pid_memory_mb(proc.pid)
    finally:
        if os.name == 'nt':
            subprocess.run(['taskkill', '/F', '/T', '/PID', str(proc.pid)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()

    report = {
        "mode": mode,
        "python_version": sys.version.split()[0],
        "memory_inproc": {
            "start": mem_start,
            "after_multilabel_load": mem_after_ml,
            "after_rf150_load": mem_after_rf150,
            "end": mem_inproc_end,
        },
        "models": {
            "multilabel_9_logreg": {
                "file_size_bytes": os.path.getsize(multilabel_path),
                "load_ms": round(ml_load_ms, 2),
                "cpu_utilization_pct": lr_cpu_pct,
                "single_latency": stats(lr_times),
                "batch16_latency": stats(lr_batch_times),
            },
            "relationship_rf_150tree": {
                "file_size_bytes": os.path.getsize(rf150_path),
                "n_estimators": rf150.n_estimators,
                "load_ms": round(rf150_load_ms, 2),
                "latency": stats(rf150_times),
            },
            "relationship_rf_10tree_legacy": {
                "file_size_bytes": os.path.getsize(rf10_path),
                "n_estimators": rf10.n_estimators,
                "load_ms": round(rf10_load_ms, 2),
                "latency": stats(rf10_times),
            },
            "relationship_platt_calibrator": {
                "file_size_bytes": os.path.getsize(cal_path),
                "load_ms": round(cal_load_ms, 2),
                "latency": stats(cal_times),
            },
        },
        "flask_ml_service": {
            "cold_start_to_health_ms": cold_start_ms,
            "idle_memory": flask_mem_idle,
            "after_load_memory": flask_mem_after,
            "http_predict": stats(http_predict_times),
            "http_predict_relationship": stats(http_rel_times),
            "http_relationship_concurrency": http_concurrency,
        },
    }

    out_path = os.path.join(RESULTS_DIR, f'baseline_python_{mode}.json')
    with open(out_path, 'w') as f:
        json.dump(report, f, indent=2)
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
