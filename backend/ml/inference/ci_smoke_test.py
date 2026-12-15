import urllib.request
import json
import sys

def run_test():
    url = "http://localhost:5001/predict"
    # Deterministic all-zero 384-d input
    embedding = [0.0] * 384
    
    data = {"embedding": embedding}
    
    import os
    secret = os.environ.get('ML_SERVICE_SECRET')
    if not secret:
        env_path = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '.env'))
        if os.path.exists(env_path):
            with open(env_path, 'r', encoding='utf-8') as f:
                for line in f:
                    line = line.strip()
                    if line.startswith('ML_SERVICE_SECRET='):
                        secret = line.split('=', 1)[1].strip().strip('"').strip("'")
                        break
    if not secret:
        secret = 'test_secret'
    req = urllib.request.Request(
        url,
        data=json.dumps(data).encode('utf-8'),
        headers={
            'Content-Type': 'application/json',
            'Authorization': f'Bearer {secret}'
        },
        method='POST'
    )
    
    try:
        with urllib.request.urlopen(req, timeout=10) as response:
            status = response.getcode()
            if status != 200:
                print(f"Error: HTTP {status}")
                sys.exit(1)
                
            res_body = response.read().decode('utf-8')
            res_data = json.loads(res_body)
            
            # Verifies labels is an array
            if 'labels' not in res_data or not isinstance(res_data['labels'], list):
                print("Error: 'labels' is not a list")
                sys.exit(1)
                
            # Verifies probabilities has all 9 labels
            if 'probabilities' not in res_data:
                print("Error: 'probabilities' missing")
                sys.exit(1)
                
            probs = res_data['probabilities']
            if len(probs) != 9:
                print(f"Error: expected 9 probabilities, got {len(probs)}")
                sys.exit(1)

            # Also verify Phase 3 /predict-triage endpoint
            triage_req = urllib.request.Request(
                "http://localhost:5001/predict-triage",
                data=json.dumps({
                    "text": "Deep pothole and exposed electrical wire near school entrance.",
                    "embedding": embedding,
                    "metadata": {"upvotes": 0, "hasImage": False}
                }).encode('utf-8'),
                headers={
                    'Content-Type': 'application/json',
                    'Authorization': f'Bearer {secret}'
                },
                method='POST'
            )
            with urllib.request.urlopen(triage_req, timeout=10) as tr_resp:
                if tr_resp.getcode() != 200:
                    print(f"Error: /predict-triage HTTP {tr_resp.getcode()}")
                    sys.exit(1)
                tr_data = json.loads(tr_resp.read().decode('utf-8'))
                if 'severityScore' not in tr_data or tr_data.get('imageAnalyzed') is not False:
                    print("Error: /predict-triage payload mismatch")
                    sys.exit(1)

            print("Smoke test SUCCESS.")
            sys.exit(0)
            
    except urllib.error.HTTPError as e:
        print(f"HTTPError: {e.code}")
        print(e.read().decode('utf-8'))
        sys.exit(1)
    except Exception as e:
        print(f"Exception: {e}")
        sys.exit(1)

if __name__ == "__main__":
    run_test()
