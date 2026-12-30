import { _decorator, Button, Color, Component, Director, director, Graphics, Label, Layers, Node, profiler, sp, UITransform, view } from 'cc';

const { ccclass, property } = _decorator;

const SKELETON_COUNT = 50;
const GRID_COLS = 10;
const GRID_ROWS = 5;
const SETTLE_FRAMES = 4;
const SAMPLE_FRAMES = 10;
const REPORT_FILE_NAME = 'spine-benchmark-report.html';

interface DrawCallSample {
    min: number;
    median: number;
    max: number;
}

interface BenchmarkRow {
    skeleton: string;
    animation: string;
    drawCalls: number;
    drawCallsMin: number;
    drawCallsMax: number;
    triangles: number;
}

interface BenchmarkSummary {
    skeletonCount: number;
    instanceCount: number;
    enableBatch: boolean;
    premultipliedAlpha: boolean;
    testCount: number;
    baselineDrawCalls: number;
    minDrawCalls: number;
    maxDrawCalls: number;
    avgDrawCalls: number;
    results: BenchmarkRow[];
}

@ccclass('SpineBenchmark')
export class SpineBenchmark extends Component {
    @property([sp.SkeletonData])
    skeletonDatas: sp.SkeletonData[] = [];

    @property(Node)
    spineRoot: Node = null;

    @property(Label)
    statusLabel: Label = null;

    @property(Node)
    downloadButton: Node = null;

    private skeletons: sp.Skeleton[] = [];
    private results: BenchmarkRow[] = [];
    private baselineDrawCalls = 0;
    private reportHtml = '';

    protected onLoad(): void {
        if (!this.downloadButton) {
            return;
        }
        this.drawDownloadButton();
        this.downloadButton.active = false;
        this.downloadButton.on(Button.EventType.CLICK, this.downloadReport, this);
    }

    protected onDestroy(): void {
        this.downloadButton?.off(Button.EventType.CLICK, this.downloadReport, this);
    }

    protected start(): void {
        this.runBenchmark().catch((error) => {
            console.error('[SpineBenchmark] failed', error);
            this.setStatus(`Benchmark failed: ${error}`);
        });
    }

    private async runBenchmark(): Promise<void> {
        profiler.hideStats();
        const datas = this.skeletonDatas.filter((data) => !!data).slice().sort((a, b) => a.name.localeCompare(b.name));
        if (datas.length === 0) {
            this.setStatus('No skeletonDatas assigned');
            return;
        }

        this.clearSkeletons();
        this.setHudVisible(false);
        this.baselineDrawCalls = (await this.sampleDrawCalls()).median;
        this.setHudVisible(true);

        let totalTests = 0;
        for (const data of datas) {
            const runtime = data.getRuntimeData();
            totalTests += runtime?.animations?.length || 0;
        }

        let testIndex = 0;
        for (let dataIndex = 0; dataIndex < datas.length; dataIndex++) {
            const data = datas[dataIndex];
            const runtime = data.getRuntimeData();
            if (!runtime) {
                console.error('[SpineBenchmark] missing runtime data', data.name);
                continue;
            }

            this.spawnSkeletons(data, runtime);
            const animations = runtime.animations.map((animation) => animation.name);
            for (const animation of animations) {
                testIndex += 1;
                this.playAnimation(animation);
                this.setStatus(`${testIndex}/${totalTests}  ${data.name}  ${animation}\n50 skeletons, enableBatch=true, premultipliedAlpha=false`);
                this.setHudVisible(false);
                const sample = await this.sampleDrawCalls();
                const triangles = this.readTriangles();
                this.setHudVisible(true);
                const row: BenchmarkRow = {
                    skeleton: data.name,
                    animation,
                    drawCalls: sample.median,
                    drawCallsMin: sample.min,
                    drawCallsMax: sample.max,
                    triangles,
                };
                this.results.push(row);
                console.log(`[SpineBenchmark] ${row.skeleton} | ${row.animation} | DC ${row.drawCalls} (min ${row.drawCallsMin} max ${row.drawCallsMax}) | tris ${row.triangles}`);
            }
        }

        this.finishBenchmark(datas.length, totalTests);
    }

    private spawnSkeletons(data: sp.SkeletonData, runtime: sp.spine.SkeletonData): void {
        this.clearSkeletons();
        const visible = view.getVisibleSize();
        const cellW = visible.width / GRID_COLS;
        const cellH = visible.height / GRID_ROWS;
        const originX = -visible.width * 0.5 + cellW * 0.5;
        const originY = visible.height * 0.5 - cellH * 0.5;
        const boundW = Math.max(runtime.width || 0, 80);
        const boundH = Math.max(runtime.height || 0, 80);
        const scale = Math.min((cellW * 0.86) / boundW, (cellH * 0.86) / boundH);

        for (let i = 0; i < SKELETON_COUNT; i++) {
            const node = new Node(`spine_${i}`);
            node.layer = Layers.Enum.UI_2D;
            node.setParent(this.spineRoot);
            const col = i % GRID_COLS;
            const row = Math.floor(i / GRID_COLS);
            node.setPosition(originX + col * cellW, originY - row * cellH, 0);
            node.setScale(scale, scale, 1);
            node.addComponent(UITransform);
            const skeleton = node.addComponent(sp.Skeleton);
            skeleton.skeletonData = data;
            skeleton.enableBatch = true;
            skeleton.loop = true;
            skeleton.premultipliedAlpha = false;
            this.skeletons.push(skeleton);
        }
    }

    private playAnimation(animation: string): void {
        for (const skeleton of this.skeletons) {
            skeleton.setAnimation(0, animation, true);
        }
    }

    private clearSkeletons(): void {
        for (const skeleton of this.skeletons) {
            skeleton.node.destroy();
        }
        this.skeletons.length = 0;
        this.spineRoot?.destroyAllChildren();
    }

    private async sampleDrawCalls(): Promise<DrawCallSample> {
        await this.waitFrames(SETTLE_FRAMES);
        const samples: number[] = [];
        for (let i = 0; i < SAMPLE_FRAMES; i++) {
            await this.waitFrames(1);
            samples.push(this.readDrawCalls());
        }
        samples.sort((a, b) => a - b);
        return {
            min: samples[0],
            median: samples[Math.floor(samples.length / 2)],
            max: samples[samples.length - 1],
        };
    }

    private waitFrames(count: number): Promise<void> {
        return new Promise((resolve) => {
            let left = count;
            const onAfterDraw = (): void => {
                left -= 1;
                if (left > 0) {
                    return;
                }
                director.off(Director.EVENT_AFTER_DRAW, onAfterDraw, this);
                resolve();
            };
            director.on(Director.EVENT_AFTER_DRAW, onAfterDraw, this);
        });
    }

    private readDrawCalls(): number {
        return director.root?.device?.numDrawCalls ?? -1;
    }

    private readTriangles(): number {
        return director.root?.device?.numTris ?? -1;
    }

    private setHudVisible(visible: boolean): void {
        if (this.statusLabel) {
            this.statusLabel.node.active = visible;
        }
    }

    private setStatus(text: string): void {
        if (this.statusLabel) {
            this.statusLabel.string = text;
        }
    }

    private finishBenchmark(skeletonCount: number, testCount: number): void {
        const drawCalls = this.results.map((row) => row.drawCalls);
        const min = Math.min(...drawCalls);
        const max = Math.max(...drawCalls);
        const avg = drawCalls.reduce((sum, value) => sum + value, 0) / drawCalls.length;
        const summary: BenchmarkSummary = {
            skeletonCount,
            instanceCount: SKELETON_COUNT,
            enableBatch: true,
            premultipliedAlpha: false,
            testCount,
            baselineDrawCalls: this.baselineDrawCalls,
            minDrawCalls: min,
            maxDrawCalls: max,
            avgDrawCalls: Number(avg.toFixed(2)),
            results: this.results,
        };
        (globalThis as any).spineBenchmarkResults = summary;
        this.reportHtml = this.buildHtmlReport(summary);
        (globalThis as any).spineBenchmarkReportHtml = this.reportHtml;
        console.log('[SpineBenchmark] COMPLETE', JSON.stringify(summary));
        this.setStatus(`Done  ${testCount} tests  50 skeletons  batch on  PMA off\nDC min ${min}  max ${max}  avg ${avg.toFixed(1)}\nbaseline ${this.baselineDrawCalls}\nDownload the HTML report`);
        if (this.downloadButton) {
            this.downloadButton.active = true;
        }
        profiler.showStats();
    }

    private drawDownloadButton(): void {
        const graphics = this.downloadButton.getComponent(Graphics);
        const ui = this.downloadButton.getComponent(UITransform);
        if (!graphics || !ui) {
            return;
        }
        const width = ui.contentSize.width;
        const height = ui.contentSize.height;
        graphics.clear();
        graphics.fillColor = new Color(36, 112, 196, 255);
        graphics.roundRect(-width * 0.5, -height * 0.5, width, height, 8);
        graphics.fill();
    }

    private downloadReport(): void {
        if (!this.reportHtml) {
            return;
        }
        const blob = new Blob([this.reportHtml], { type: 'text/html;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = REPORT_FILE_NAME;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }

    private buildHtmlReport(summary: BenchmarkSummary): string {
        const generatedAt = new Date().toISOString();
        const rows = this.buildResultRows(summary.results);
        const chart = this.buildDrawCallChart(summary.results, summary.maxDrawCalls);
        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>Spine benchmark report</title>
<style>
body { font-family: sans-serif; margin: 24px; color: #111; background: #fff; }
h1 { margin-bottom: 8px; }
.meta { color: #444; margin-bottom: 20px; }
table { border-collapse: collapse; width: 100%; }
th, td { border: 1px solid #ccc; padding: 6px 8px; text-align: left; }
th { background: #f3f3f3; }
td.num { text-align: right; }
td.skeleton { vertical-align: middle; font-weight: 600; }
h2 { margin: 32px 0 8px; }
.chart-note { color: #444; margin-bottom: 12px; }
.bar-row { display: flex; align-items: center; gap: 8px; margin: 2px 0; font-size: 12px; }
.bar-label { width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bar-track { flex: 1; background: #eee; height: 14px; }
.bar-fill { height: 14px; background: #2470c4; }
.bar-value { width: 48px; text-align: right; }
</style>
</head>
<body>
<h1>Spine benchmark report</h1>
<p class="meta">Generated ${this.escapeHtml(generatedAt)}</p>
<ul>
<li>Skeletons: ${summary.skeletonCount}</li>
<li>Instances: ${summary.instanceCount}</li>
<li>Enable batch: ${summary.enableBatch}</li>
<li>Premultiplied alpha: ${summary.premultipliedAlpha}</li>
<li>Tests: ${summary.testCount}</li>
<li>Baseline draw calls: ${summary.baselineDrawCalls}</li>
<li>Min draw calls: ${summary.minDrawCalls}</li>
<li>Max draw calls: ${summary.maxDrawCalls}</li>
<li>Average draw calls: ${summary.avgDrawCalls}</li>
</ul>
<table>
<thead>
<tr><th>Skeleton</th><th>Animation</th><th>Draw calls</th><th>Min</th><th>Max</th><th>Triangles</th></tr>
</thead>
<tbody>
${rows}
</tbody>
</table>
<h2>Draw calls by animation</h2>
<p class="chart-note">Sorted from highest to lowest draw calls.</p>
${chart}
</body>
</html>`;
    }

    private buildDrawCallChart(results: BenchmarkRow[], maxDrawCalls: number): string {
        const sorted = results.slice().sort((a, b) => {
            if (b.drawCalls !== a.drawCalls) {
                return b.drawCalls - a.drawCalls;
            }
            const skeletonOrder = a.skeleton.localeCompare(b.skeleton);
            if (skeletonOrder !== 0) {
                return skeletonOrder;
            }
            return a.animation.localeCompare(b.animation);
        });
        const scale = Math.max(maxDrawCalls, 1);
        return sorted.map((row) => {
            const width = (row.drawCalls / scale) * 100;
            const label = `${this.escapeHtml(row.skeleton)} / ${this.escapeHtml(row.animation)}`;
            return `<div class="bar-row"><div class="bar-label" title="${label}">${label}</div><div class="bar-track"><div class="bar-fill" style="width:${width.toFixed(2)}%"></div></div><div class="bar-value">${row.drawCalls}</div></div>`;
        }).join('');
    }

    private buildResultRows(results: BenchmarkRow[]): string {
        const rows: string[] = [];
        let index = 0;
        while (index < results.length) {
            const skeleton = results[index].skeleton;
            let span = 1;
            while (index + span < results.length && results[index + span].skeleton === skeleton) {
                span += 1;
            }
            for (let offset = 0; offset < span; offset++) {
                const row = results[index + offset];
                const cells = `<td>${this.escapeHtml(row.animation)}</td><td class="num">${row.drawCalls}</td><td class="num">${row.drawCallsMin}</td><td class="num">${row.drawCallsMax}</td><td class="num">${row.triangles}</td>`;
                if (offset === 0) {
                    rows.push(`<tr><td class="skeleton" rowspan="${span}">${this.escapeHtml(skeleton)}</td>${cells}</tr>`);
                } else {
                    rows.push(`<tr>${cells}</tr>`);
                }
            }
            index += span;
        }
        return rows.join('');
    }

    private escapeHtml(value: string): string {
        return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
}
