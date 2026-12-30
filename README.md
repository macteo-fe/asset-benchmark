# Spine benchmark

Open with **Cocos Creator 3.8.5**.

Spines are gitignored. Copy Spine exports (`json`/`skel` + `atlas` + `png`) into `assets/spines/`.

1. Open `assets/scene/spine-benchmark.scene`.
2. On the **Benchmark** node, assign SkeletonData assets to `skeletonDatas`.
3. Preview. Each skeleton plays every animation on 50 instances (`enableBatch` on, PMA off) and records draw calls.
4. When it finishes, click Download for `spine-benchmark-report.html`.
