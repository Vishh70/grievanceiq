# benchmarks/export_summary_csv.py
# Aggregates all Phase 2 JSON benchmark results into a single machine-readable CSV.

import os
import json
import csv

RESULTS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'results')


def load_json(name):
    p = os.path.join(RESULTS_DIR, name)
    if not os.path.exists(p):
        return None
    with open(p, 'r', encoding='utf-8') as f:
        return json.load(f)


def main():
    rows = []

    for mode in ['local', 'constrained']:
        nb = load_json(f'baseline_node_{mode}.json')
        if nb:
            m = nb['minilm_node']
            rows.append({
                'category': f'baseline_node_{mode}',
                'component': m['model'],
                'runtime': f"Node {nb['node_version']} (@xenova/transformers)",
                'artifact_mb': m['artifact_size_mb'],
                'load_ms': m['model_init_ms'],
                'steady_rss_mb': m['rss_after_seq_mb'],
                'peak_rss_mb': m['peak_rss_mb'],
                'avg_ms': m['latency']['avg_ms'],
                'p50_ms': m['latency']['p50_ms'],
                'p95_ms': m['latency']['p95_ms'],
                'p99_ms': m['latency']['p99_ms'],
                'throughput_rps': m['latency']['throughput_rps'],
                'quality_metric': 'baseline_node_minilm',
            })
            im = nb['image_preprocessing_sharp']
            rows.append({
                'category': f'baseline_node_{mode}',
                'component': 'sharp_webp_640px_compress',
                'runtime': f"Node {nb['node_version']} (sharp/libvips)",
                'artifact_mb': 0,
                'load_ms': 0,
                'steady_rss_mb': im['rss_end_mb'],
                'peak_rss_mb': im['peak_rss_mb'],
                'avg_ms': im['latency']['avg_ms'],
                'p50_ms': im['latency']['p50_ms'],
                'p95_ms': im['latency']['p95_ms'],
                'p99_ms': im['latency']['p99_ms'],
                'throughput_rps': im['latency']['throughput_rps'],
                'quality_metric': f"ratio={im['compression_ratio']}x",
            })

        pb = load_json(f'baseline_python_{mode}.json')
        if pb:
            for key, label in [
                ('multilabel_9_logreg', '9x LogisticRegression'),
                ('relationship_rf_150tree', 'RandomForest 150-tree'),
                ('relationship_rf_10tree_legacy', 'RandomForest 10-tree (legacy)'),
            ]:
                mod = pb['models'][key]
                lat = mod.get('single_latency') or mod.get('latency')
                rows.append({
                    'category': f'baseline_python_{mode}',
                    'component': label,
                    'runtime': f"Python {pb['python_version']} (scikit-learn)",
                    'artifact_mb': round(mod['file_size_bytes'] / (1024 * 1024), 3),
                    'load_ms': mod['load_ms'],
                    'steady_rss_mb': pb['flask_ml_service']['after_load_memory']['rss_mb'],
                    'peak_rss_mb': pb['flask_ml_service']['after_load_memory']['peak_rss_mb'],
                    'avg_ms': lat['avg_ms'],
                    'p50_ms': lat['p50_ms'],
                    'p95_ms': lat['p95_ms'],
                    'p99_ms': lat['p99_ms'],
                    'throughput_rps': lat['throughput_rps'],
                    'quality_metric': 'inproc_inference',
                })

    mn = load_json('multilingual_neural_benchmark.json')
    if mn:
        for r in mn['results']:
            rows.append({
                'category': 'multilingual_node_warm_cache',
                'component': r['model_id'],
                'runtime': 'Node @xenova/transformers',
                'artifact_mb': r['artifact_size_mb'],
                'load_ms': r['load_time_ms'],
                'steady_rss_mb': r['rss_end_mb'],
                'peak_rss_mb': r['peak_rss_mb'],
                'avg_ms': r['latency']['avg_ms'],
                'p50_ms': r['latency']['p50_ms'],
                'p95_ms': r['latency']['p95_ms'],
                'p99_ms': r['latency']['p99_ms'],
                'throughput_rps': r['latency']['throughput_rps'],
                'quality_metric': f"R@1={r['cross_lingual_en_retrieval']['recall_at_1']},MRR={r['cross_lingual_en_retrieval']['mrr']},AUC_HN={r['pair_discrimination']['auc_pos_vs_hard_neg']}",
            })

    tf = load_json('multilingual_tfidf_benchmark.json')
    if tf:
        rows.append({
            'category': 'multilingual_tfidf',
            'component': tf['model_id'],
            'runtime': 'Python scikit-learn',
            'artifact_mb': 0,
            'load_ms': tf['fit_ms'],
            'steady_rss_mb': '',
            'peak_rss_mb': '',
            'avg_ms': tf['avg_transform_ms'],
            'p50_ms': '',
            'p95_ms': tf['p95_transform_ms'],
            'p99_ms': '',
            'throughput_rps': '',
            'quality_metric': f"R@1={tf['cross_lingual_en_retrieval']['recall_at_1']},MRR={tf['cross_lingual_en_retrieval']['mrr']},AUC_HN={tf['pair_discrimination']['auc_pos_vs_hard_neg']}",
        })

    po = load_json('python_ort_architecture_benchmark.json')
    if po:
        for r in po['text_ort']:
            rows.append({
                'category': 'multilingual_python_ort_tokenizers',
                'component': r['model_id'],
                'runtime': r['runtime'],
                'artifact_mb': r['artifact_size_mb'],
                'load_ms': r['load_time_ms'],
                'steady_rss_mb': r['mem_end']['rss_mb'],
                'peak_rss_mb': r['mem_end']['peak_rss_mb'],
                'avg_ms': r['latency']['avg_ms'],
                'p50_ms': r['latency']['p50_ms'],
                'p95_ms': r['latency']['p95_ms'],
                'p99_ms': r['latency']['p99_ms'],
                'throughput_rps': r['latency']['throughput_rps'],
                'quality_metric': f"R@1={r['recall_at_1']},MRR={r['mrr']}",
            })
        for r in po['vision_ort']:
            rows.append({
                'category': 'vision_python_ort',
                'component': r['model_id'],
                'runtime': r['runtime'],
                'artifact_mb': r['model_size_mb'],
                'load_ms': r['load_time_ms'],
                'steady_rss_mb': r['mem_end']['rss_mb'],
                'peak_rss_mb': r['mem_end']['peak_rss_mb'],
                'avg_ms': r['inference_latency']['avg_ms'],
                'p50_ms': r['inference_latency']['p50_ms'],
                'p95_ms': r['inference_latency']['p95_ms'],
                'p99_ms': r['inference_latency']['p99_ms'],
                'throughput_rps': r['inference_latency']['throughput_rps'],
                'quality_metric': f"margin={r['similarity_evaluation']['same_cat_vs_diff_cat_margin']}",
            })

    sp = load_json('python_sentencepiece_arch_benchmark.json')
    if sp:
        m5 = sp['memory_progression']['5_after_combined_inference']
        rows.append({
            'category': 'combined_arch_sentencepiece_ort',
            'component': 'e5-small + EfficientNet-Lite0 + 9xLogReg + 150-RF',
            'runtime': 'Python ORT + SentencePiece mmap',
            'artifact_mb': 133.8,
            'load_ms': round(sum(sp['load_times_ms'].values()), 2),
            'steady_rss_mb': m5['rss_mb'],
            'peak_rss_mb': m5['peak_rss_mb'],
            'avg_ms': sp['e5_latency_ms']['avg'],
            'p50_ms': sp['e5_latency_ms']['p50'],
            'p95_ms': sp['e5_latency_ms']['p95'],
            'p99_ms': '',
            'throughput_rps': '',
            'quality_metric': f"R@1={sp['multilingual_retrieval']['recall_at_1']},headroom_512={sp['headroom_mb_under_512']}MB",
        })

    vb = load_json('vision_benchmark.json')
    if vb:
        h = vb['results'].get('hashes', {})
        for hk in ['dhash', 'phash']:
            if hk in h:
                rows.append({
                    'category': 'vision_node_hashes',
                    'component': hk,
                    'runtime': 'Node sharp',
                    'artifact_mb': 0,
                    'load_ms': 0,
                    'steady_rss_mb': h['rss_delta_mb'],
                    'peak_rss_mb': h['rss_delta_mb'],
                    'avg_ms': h[hk]['latency']['avg_ms'],
                    'p50_ms': h[hk]['latency']['p50_ms'],
                    'p95_ms': h[hk]['latency']['p95_ms'],
                    'p99_ms': h[hk]['latency']['p99_ms'],
                    'throughput_rps': h[hk]['latency']['throughput_rps'],
                    'quality_metric': f"comp_dist={h[hk]['distance_summary_bits_of_64']['mean_hamming_compressed']}/64",
                })
        for ck in ['clip_vision', 'clip_both']:
            c = vb['results'].get(ck, {})
            if 'inference_latency' in c:
                rows.append({
                    'category': 'vision_node_clip',
                    'component': c['model_id'],
                    'runtime': 'Node @xenova/transformers',
                    'artifact_mb': 146.5 if ck == 'clip_both' else 85.0,
                    'load_ms': c['load_time_ms'],
                    'steady_rss_mb': c['rss_end_mb'],
                    'peak_rss_mb': c['peak_rss_mb'],
                    'avg_ms': c['inference_latency']['avg_ms'],
                    'p50_ms': c['inference_latency']['p50_ms'],
                    'p95_ms': c['inference_latency']['p95_ms'],
                    'p99_ms': c['inference_latency']['p99_ms'],
                    'throughput_rps': c['inference_latency']['throughput_rps'],
                    'quality_metric': f"margin={c['similarity_evaluation']['same_cat_vs_diff_cat_margin']}",
                })

    out_csv = os.path.join(RESULTS_DIR, 'phase2_benchmark_summary.csv')
    fieldnames = [
        'category', 'component', 'runtime', 'artifact_mb', 'load_ms',
        'steady_rss_mb', 'peak_rss_mb', 'avg_ms', 'p50_ms', 'p95_ms', 'p99_ms',
        'throughput_rps', 'quality_metric'
    ]
    with open(out_csv, 'w', newline='', encoding='utf-8') as f:
        w = csv.DictWriter(f, fieldnames=fieldnames)
        w.writeheader()
        w.writerows(rows)
    print(f"Wrote {len(rows)} rows to {out_csv}")


if __name__ == '__main__':
    main()
