"""Disposable BGE-M3 / Qdrant acceptance. Only the runner's synthetic library is writable."""
import argparse
import http.client
import json
import math
import os
import time
import urllib.error
import urllib.parse
import urllib.request

API = "http://127.0.0.1:18080/api/v1/"
COLLECTION = "http://127.0.0.1:6333/collections/aether_acceptance"
OLLAMA = "http://127.0.0.1:11434/api/"
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))

# Each row is one relevant document, a paraphrase and a cross-language query.
# No query is part of the indexed text. Keep the acceptance thresholds fixed.
CASES = [
    ("向日葵的绿叶利用阳光把水和二氧化碳合成有机物，并释放氧气。", "植物怎样靠日照制造养分", "How does photosynthesis feed a plant?"),
    ("地球遮住照射月球的太阳光，月面落入地球的影子，形成月食。", "满月突然变暗发红的天文原因", "What causes a lunar eclipse?"),
    ("面团发酵时，酵母分解糖并产生二氧化碳气泡，烘烤后面包变得松软。", "馒头为什么会膨胀起来", "Why does bread dough rise before baking?"),
    ("二分查找每次比较有序数组的中间值，把可能的范围缩小一半。", "怎样快速定位排序列表中的目标元素", "Find an item in a sorted array by halving the search space"),
    ("钢琴右侧的延音踏板抬起制音器，手指离开琴键后琴弦仍可持续振动。", "松开按键以后怎样让乐器继续发声", "What does the sustain pedal on a piano do?"),
    ("候鸟会根据季节变化在繁殖地和越冬地之间迁徙，寻找食物和适宜气候。", "为什么大雁入秋后要往南飞", "Why do flocks of birds migrate in autumn?"),
    ("城市路面设置透水铺装和下凹式绿地，使暴雨径流渗入土壤，减少积水。", "海绵街区怎样应对短时强降雨", "How can urban design prevent storm water flooding?"),
    ("手动相机的快门速度决定感光时间，短曝光有助于凝固高速运动的物体。", "拍摄奔跑的运动员怎样避免拖影", "How do photographers freeze fast action without blur?"),
    ("等高线连接海拔相同的点，线条越密集，山坡通常越陡峭。", "从地形图如何判断爬山坡度", "Estimate a hillside gradient from a contour map"),
    ("图书馆根据索书号将书籍分区排列，读者可从馆藏目录确定楼层和书架。", "借阅时怎样找到一本书的摆放位置", "How do I locate a volume in a library using a call number?"),
    ("陶瓷工匠先将黏土拉坯成型，晾干后施釉并放入窑炉高温烧制。", "制作带光泽的瓷碗有哪些工序", "What are the steps for glazing and firing pottery?"),
    ("数据库事务中的多个写入要么全部提交，要么全部回滚，转账失败时两边余额都不变。", "如何避免扣款成功但收款方没有到账", "How does transactional atomicity keep a bank transfer consistent?"),
]


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def request(url, body=None, method=None, *, timeout=90):
    encoded = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=encoded, method=method, headers={"Content-Type": "application/json"})
    with HTTP.open(req, timeout=timeout) as res:
        return json.loads(res.read()), res.headers


def api(path, body=None, method=None):
    return request(API + path, body, method)[0].get("data")


def search(query):
    data, headers = request(API + "atoms/search?query=" + urllib.parse.quote(query) + "&limit=12")
    return headers.get("X-Search-Mode"), [hit["atom"]["id"] for hit in data["data"]]


def summary(ranks):
    return {"n": len(ranks), "top1": ranks.count(1), "top3": sum(r <= 3 for r in ranks),
            "mrr": round(sum(1 / r for r in ranks if math.isfinite(r)) / len(ranks), 4)}


def measure(ids, lookup, *, report=True):
    for lang, index in (("zh", 1), ("en", 2)):
        ranks = []
        for expected, case in zip(ids, CASES, strict=True):
            mode, results = lookup(case[index])
            require(mode == "hybrid", f"semantic provider missing during {lang} query")
            require(len(set(results)) == len(results), "duplicate result")
            require(set(results) <= set(ids), "unexpected library result")
            ranks.append(results.index(expected) + 1 if expected in results else math.inf)
        score = summary(ranks)
        if report:
            print(f"RETRIEVAL {lang} {json.dumps(score)}", flush=True)
        require(score["n"] == 12 and score["top1"] >= 9 and score["top3"] >= 11,
                f"retrieval quality below acceptance floor for {lang}")


def points():
    try:
        response, _ = request(COLLECTION + "/points/scroll", {"limit": 100, "with_payload": True, "with_vector": False})
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return {}
        raise
    return {p["id"]: p["payload"]["text_revision"] for p in response["result"]["points"]}


def wait_for(predicate, label):
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(1)
    raise RuntimeError("Timed out waiting for " + label)


def wait_for_ollama(*, attempts=45, delay=2):
    # Docker can accept TCP connections before the restarted server can serve HTTP.
    for attempt in range(attempts):
        try:
            tags, _ = request(OLLAMA + "tags", timeout=5)
            if any(m["name"].split(":")[0] == "bge-m3" for m in tags["models"]):
                print("READY bge-m3 listed after restart, attempt", attempt + 1)
                return
        except urllib.error.HTTPError as exc:
            if not 500 <= exc.code < 600:
                raise
        except (OSError, http.client.HTTPException):
            pass
        if attempt + 1 < attempts:
            time.sleep(delay)
    raise RuntimeError("Ollama did not list bge-m3 after restart")


def run(phase):
    # Never send fixture writes to an ordinary local installation.
    require(os.environ.get("AETHER_RUNNER_ORIGIN") == "github-hosted" and
            os.environ.get("GITHUB_ACTIONS") == "true" and os.environ.get("GITHUB_RUN_ID"),
            "Requires the dedicated hosted runner")
    marker = "probefallback" + os.environ["GITHUB_RUN_ID"]
    if phase == "recovered":
        wait_for_ollama()
    if phase != "fresh":
        mode, ids = search(marker)
        expected = "text" if phase == "outage" else "hybrid"
        require(mode == expected and ids and ids[0] == 1, "missing keyword match or incorrect fallback")
        require(len(points()) == len(CASES) - 1, "unexpected vector count")
        print(f"ACCEPT {phase} mode={mode} literal_rank=1 points={len(points())}")
        return
    require(not api("atoms")["content"] and not points(), "fixture must start empty")
    models = request(OLLAMA + "tags")[0]["models"]
    digest = next(m["digest"] for m in models if m["name"].split(":")[0] == "bge-m3")
    vector = request(OLLAMA + "embeddings", {"model": "bge-m3", "prompt": "测试语义向量"})[0]["embedding"]
    require(len(vector) == 1024 and all(map(math.isfinite, vector)) and any(vector), "invalid embedding")
    print("MODEL bge-m3", digest, "dimensions", len(vector), "Ollama", request(OLLAMA + "version")[0]["version"])
    ids = [api("atoms", {"contentType": "TEXT", "contentText": row[0] + (" " + marker if i == 0 else "")})["id"]
           for i, row in enumerate(CASES)]
    require(ids[0] == 1, "fixture must use a new database")
    wait_for(lambda: set(points()) == set(ids), "fresh Qdrant vectors")
    require(request(COLLECTION)[0]["result"]["config"]["params"]["vectors"]["size"] == 1024, "unexpected index size")
    measure(ids, search)
    before = points()
    api(f"atoms/{ids[1]}", {"contentText": "地球投下的阴影解释了月食期间的亮度变化。"}, "PATCH")
    api(f"atoms/{ids[-1]}", method="DELETE")
    wait_for(lambda: points().get(ids[1], -1) > before[ids[1]] and ids[-1] not in points(), "edit and tombstone")
    require(ids[-1] not in search(CASES[-1][1])[1], "deleted document visible")
    print("ACCEPT fresh dimensions=1024 edited=1 deleted=1 remaining=11")


def self_test():
    require(len({row[0] for row in CASES}) == 12, "fixture length")
    require(summary([1, 2, 3, math.inf]) == {"n": 4, "top1": 1, "top3": 3, "mrr": 0.4583}, "MRR")
    ids = list(range(1, 13))
    key = {query: i for i, row in enumerate(CASES, 1) for query in row[1:]}
    require(len(key) == 24, "duplicate queries")
    measure(ids, lambda query: ("hybrid", [key[query]]), report=False)
    for bad in (("text", [1]), ("hybrid", [1, 1]), ("hybrid", [1]), ("hybrid", [99])):
        try:
            measure(ids, lambda _: bad, report=False)
        except RuntimeError:
            continue
        raise RuntimeError("metric accepted invalid results")
    print("PASS scoring controls only, no provider called")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("phase", choices=("controls", "fresh", "outage", "recovered"))
    choice = parser.parse_args().phase
    if choice == "controls":
        self_test()
    else:
        run(choice)
