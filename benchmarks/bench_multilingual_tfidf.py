# benchmarks/bench_multilingual_tfidf.py
# Phase 2 Task 3: Lightweight character n-gram TF-IDF multilingual baseline

import os
import json
import time
import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIXTURE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'multilingual_civic_benchmark.json')
RESULTS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'results')
os.makedirs(RESULTS_DIR, exist_ok=True)


def compute_auc(pos, neg):
    wins, total = 0.0, 0
    for p in pos:
        for n in neg:
            total += 1
            if p > n:
                wins += 1.0
            elif p == n:
                wins += 0.5
    return round(wins / total, 4) if total else 0.0


def main():
    with open(FIXTURE_PATH, 'r', encoding='utf-8') as f:
        fixture = json.load(f)

    items = []
    for cl in fixture['clusters']:
        for it in cl['items']:
            items.append({
                'id': it['id'],
                'cluster_id': cl['cluster_id'],
                'lang': it['lang'],
                'text': it['text'],
            })

    texts = [x['text'] for x in items]
    t0 = time.perf_counter()
    vec = TfidfVectorizer(analyzer='char_wb', ngram_range=(3, 5), lowercase=True, sublinear_tf=True)
    X = vec.fit_transform(texts)
    fit_ms = (time.perf_counter() - t0) * 1000

    # Inference latency on single queries
    latencies = []
    for t in texts:
        t0 = time.perf_counter()
        _ = vec.transform([t])
        latencies.append((time.perf_counter() - t0) * 1000)

    en_indices = [i for i, x in enumerate(items) if x['lang'] == 'en']
    non_en_indices = [i for i, x in enumerate(items) if x['lang'] != 'en']

    X_en = X[en_indices]
    r1 = r3 = r5 = 0
    mrr_sum = 0.0
    per_lang = {}

    for qi in non_en_indices:
        q = items[qi]
        sims = cosine_similarity(X[qi], X_en)[0]
        order = np.argsort(-sims)
        ranked_clusters = [items[en_indices[idx]]['cluster_id'] for idx in order]
        rank = ranked_clusters.index(q['cluster_id']) + 1
        lang = q['lang']
        if lang not in per_lang:
            per_lang[lang] = {'count': 0, 'r1': 0, 'r3': 0, 'mrr': 0.0, 'sims': []}
        per_lang[lang]['count'] += 1
        per_lang[lang]['sims'].append(float(sims[order[rank - 1]]))
        if rank == 1:
            r1 += 1
            per_lang[lang]['r1'] += 1
        if rank <= 3:
            r3 += 1
            per_lang[lang]['r3'] += 1
        if rank <= 5:
            r5 += 1
        mrr_sum += 1.0 / rank
        per_lang[lang]['mrr'] += 1.0 / rank

    pos_sims, neg_sims = [], []
    sim_mat = cosine_similarity(X)
    for i in range(len(items)):
        for j in range(i + 1, len(items)):
            if items[i]['cluster_id'] == items[j]['cluster_id']:
                pos_sims.append(float(sim_mat[i, j]))
            else:
                neg_sims.append(float(sim_mat[i, j]))

    hn_sims = []
    for hn in fixture['hard_negatives']:
        va = vec.transform([hn['text_a']])
        vb = vec.transform([hn['text_b']])
        hn_sims.append(float(cosine_similarity(va, vb)[0][0]))

    per_lang_summary = {
        lang: {
            'queries': d['count'],
            'recall_at_1': round(d['r1'] / d['count'], 4),
            'recall_at_3': round(d['r3'] / d['count'], 4),
            'mrr': round(d['mrr'] / d['count'], 4),
            'mean_pos_sim': round(float(np.mean(d['sims'])), 4),
        }
        for lang, d in per_lang.items()
    }

    report = {
        'model_id': 'char_wb_tfidf_3_5',
        'vocab_size': len(vec.vocabulary_),
        'fit_ms': round(fit_ms, 2),
        'avg_transform_ms': round(float(np.mean(latencies)), 3),
        'p95_transform_ms': round(float(np.percentile(latencies, 95)), 3),
        'cross_lingual_en_retrieval': {
            'total_queries': len(non_en_indices),
            'recall_at_1': round(r1 / len(non_en_indices), 4),
            'recall_at_3': round(r3 / len(non_en_indices), 4),
            'recall_at_5': round(r5 / len(non_en_indices), 4),
            'mrr': round(mrr_sum / len(non_en_indices), 4),
            'per_language': per_lang_summary,
        },
        'pair_discrimination': {
            'mean_positive_sim': round(float(np.mean(pos_sims)), 4),
            'mean_cross_cluster_neg_sim': round(float(np.mean(neg_sims)), 4),
            'mean_hard_neg_sim': round(float(np.mean(hn_sims)), 4),
            'pos_minus_hard_neg_margin': round(float(np.mean(pos_sims) - np.mean(hn_sims)), 4),
            'auc_pos_vs_all_neg': compute_auc(pos_sims, neg_sims),
            'auc_pos_vs_hard_neg': compute_auc(pos_sims, hn_sims),
        },
    }

    out_path = os.path.join(RESULTS_DIR, 'multilingual_tfidf_benchmark.json')
    with open(out_path, 'w') as f:
        json.dump(report, f, indent=2)
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
