import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import ts from "typescript";
import { setTimelineDependencies } from "../server/timeline-dependencies.mjs";

async function startServer(context, prepareDataDir) {
  const dataDir = await mkdtemp(join(tmpdir(), "release-hub-test-"));
  if (prepareDataDir) await prepareDataDir(dataDir);
  const child = spawn(process.execPath, ["server/main.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, PORT: "0", DATA_DIR: dataDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  context.after(() => child.kill());

  return new Promise((resolve, reject) => {
    let errors = "";
    const timer = setTimeout(() => reject(new Error(`Server start timed out: ${errors}`)), 5000);
    child.once("error", reject);
    child.stderr.on("data", (chunk) => { errors += String(chunk); });
    child.stdout.on("data", (chunk) => {
      const match = String(chunk).match(/http:\/\/[^:]+:(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(`http://127.0.0.1:${match[1]}`);
      }
    });
  });
}

async function requestJson(url, init) {
  const response = await fetch(url, init);
  return { response, body: await response.json() };
}

async function createRelease(baseUrl, overrides = {}) {
  const input = { systemId: "MEMBER", name: "会員基盤リリース", projectNumber: "PJ-MEMBER-001", releaseDate: "2026-08-01 22:00", environment: "Production", manager: "山田", ...overrides };
  const work = {
    release: { id: 0, ...input, status: "準備中", updatedBy: input.manager, updatedAt: new Date().toISOString() },
    timeline: [], staffing: [], approvals: [], links: [],
  };
  const { response, body } = await requestJson(`${baseUrl}/v2/releases`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(work),
  });
  assert.equal(response.status, 201);
  return body;
}

async function saveRelease(baseUrl, work) {
  return requestJson(`${baseUrl}/v2/releases/${work.release.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...work, id: work.release.id }),
  });
}

async function patchRelease(baseUrl, id, patch) {
  return requestJson(`${baseUrl}/v2/releases/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, ...patch }),
  });
}

test("SPA contains editable release-operation controls", async () => {
  const [app, apiClient, html, styles] = await Promise.all([
    readFile(new URL("../src/App.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/api.ts", import.meta.url), "utf8"),
    readFile(new URL("../index.html", import.meta.url), "utf8"),
    readFile(new URL("../src/styles.css", import.meta.url), "utf8"),
  ]);
  for (const label of ["タイムチャート", "ALL-IN-ONE", "オールインワン表示", "リリース作業", "リリース作業を登録", "一覧を更新", "作業一覧へ戻る", "この作業", "共有URLをコピー", "URLをコピーしました", "作業をコピー", "コピーを作成", "明細をコピー", "プロジェクト番号（任意）", "プロジェクト番号未設定", "作業をグループ化", "グループなし", "SystemIDを入力または候補から絞り込み", "プロジェクト番号を入力または候補から絞り込み", "作業状態で絞り込み", "未完了", "作業を削除", "この操作は取り消せません", "作業カレンダー", "前の月", "次の月", "作業日", "開始時刻", "終了時刻", "開始から", "実績開始日時", "実績終了日時", "今を開始に設定", "今を終了に設定", "作業中は実績開始のみ入力", "実績を編集", "表示範囲外", "ガント", "当日体制", "＋ 体制", "対応開始日時", "電話番号", "対応形態", "現地", "リモート", "オンコール", "その他", "場所・拠点・補足（任意）", "開始日時", "作業情報を編集", "作業タイトル", "内容（任意）", "紐づける申請物（任意）", "紐づける手順書・関連リンク（任意）", "申請物一覧へ申請", "コンチプラン", "ドラッグして並べ替え", "上下にドラッグ", "5分単位でドラッグ変更", "対応時間帯をドラッグで移動", "対応開始時刻をドラッグで変更", "対応終了時刻をドラッグで変更", "明細を表示", "申請物一覧", "申請物を編集", "未申請", "申請中", "回付済", "結了済", "申請リンク（任意）", "手順書・関連リンク", "リンク情報を編集", "URL（任意）", "情報を編集", "リンク未登録", "備考（任意）", "この明細を削除", "そのまま開く", "クリップボードからペースト", "URLエンコード", "当日作業の開始から8時間", "当日体制から選択または入力", "種別", "入力内容を保存できません", "▶ 開始", "✓ 完了", "申請種別管理", "申請種別を追加", "認証・権限制御なし", "自由入力対応", "申請種別（任意）", "候補から選択または手入力"]) {
    assert.match(app, new RegExp(label));
  }
  assert.match(app, /PreviewModal/);
  assert.match(app, /target="_blank"/);
  assert.match(app, /release-hub-splash\.png/);
  assert.match(app, /onTimeChange/);
  assert.match(app, /gantt-resize-handle/);
  assert.match(app, /AllInOneList/);
  assert.doesNotMatch(app, /≋ 統合/);
  assert.match(app, /Math\.round\(rawDelta \/ 5\) \* 5/);
  assert.match(app, /lockedRangeRef/);
  assert.doesNotMatch(app, /Math\.max\(2\.5, \(\(end - start\)/);
  assert.match(app, /getTimezoneOffset\(\) \* 60_000/);
  assert.match(app, /setInterval\(\(\) => setCurrentMinute\(currentLocalMinutes\(\)\), 30_000\)/);
  assert.match(app, /\[15, 30, 60\]\.map/);
  assert.match(app, /values\.startAt =/);
  assert.doesNotMatch(app, /name="version"/);
  assert.match(app, /name="projectNumber"/);
  assert.match(app, /projectGroups\.map/);
  assert.match(app, /name="due" type="date"/);
  assert.doesNotMatch(app, /name="url"[^>]*required/);
  assert.match(app, /status === "承認済み"\) return "結了済"/);
  assert.match(app, /searchParams\.set\("release"/);
  assert.match(app, /addEventListener\("popstate"/);
  assert.match(app, /demoWorksRef\.current\.find/);
  assert.match(app, /navigator\.clipboard\.writeText/);
  assert.match(app, /navigator\.clipboard\?\.readText/);
  assert.match(app, /encodeURI\(decodeURI\(input\.value\)\)/);
  assert.match(app, /useState<"list" \| "gantt">\("gantt"\)/);
  assert.match(app, /function deleteDetail/);
  assert.match(app, /function updateApprovalStatus/);
  assert.match(app, /onOpenApproval/);
  assert.match(app, /buildReleaseCopy/);
  assert.match(app, /const minuteDelta =/);
  assert.match(app, /actualStartAt: "", actualEndAt: "", status: "未着手"/);
  assert.match(app, /status: "未申請", url: ""/);
  assert.match(app, /item\.kind \|\| "作業"/);
  assert.match(app, /toMinutes\(staffingStartAt\) \+ 8 \* 60/);
  assert.match(app, /list="staffing-owner-options"/);
  assert.match(app, /name="workMode"/);
  assert.match(app, /normalizeStaffingMode/);
  assert.match(app, /staffing-mode-badge/);
  assert.match(app, /role="alert"/);
  assert.match(app, /updateTimelineStatus/);
  assert.match(app, /name="approvalId"/);
  assert.match(app, /name="resourceLinkId"/);
  assert.match(app, /name="component" list="timeline-component-options"/);
  assert.match(app, /list="system-filter-options"/);
  assert.match(app, /searchParams\.get\("systemid"\)/);
  assert.match(app, /useState\(systemFilterFromUrl\)/);
  assert.match(app, /searchParams\.set\("systemid", query\)/);
  assert.match(app, /searchParams\.delete\("systemid"\)/);
  assert.match(app, /list="project-filter-options"/);
  assert.match(app, /onOpenPreview\(\{ type: "timeline", item \}\)/);
  assert.match(app, /className="gantt-action-header">操作/);
  assert.match(app, /className="gantt-action-cell"/);
  assert.match(app, /<GanttChart [^\n]*onReorder=\{onReorderTimeline\}/);
  assert.match(app, /onReorder\(item\.id, target\.id, item\.plan, target\.position, target\.groupId\)/);
  assert.match(app, /content: String\(values\.content/);
  const detailHeaderSource = app.slice(app.indexOf('function WorkDetail'), app.indexOf('<div id="overview"'));
  assert.match(detailHeaderSource, /loading \? "更新中" : "更新"/);
  assert.match(detailHeaderSource, /release-edit-banner[\s\S]*読み取り専用で表示中[\s\S]*更新して編集/);
  assert.doesNotMatch(detailHeaderSource, /作業明細を追加/);
  assert.match(app, /approvalCategoryAdminFromUrl/);
  assert.match(app, /list="approval-category-options"/);
  assert.match(app, /sampleApprovalCategories/);
  const timelineModalSource = app.slice(app.indexOf('{type === "timeline"'), app.indexOf('{type === "approval"'));
  assert.ok(timelineModalSource.indexOf('name="title"') < timelineModalSource.indexOf('name="plan"'));
  const previewSource = app.slice(app.indexOf("function PreviewModal"));
  assert.doesNotMatch(previewSource, /onClick=\{onClose\}>閉じる<\/button>/);
  assert.match(apiClient, /\/v2\/releases/);
  assert.match(apiClient, /ReleaseWorkSection/);
  assert.match(apiClient, /method: "PATCH"/);
  assert.match(app, /const save = saveQueueRef\.current\.then/);
  assert.match(app, /const error = await commit\(\{ \.\.\.current, timelineGroups \}, "timelineGroups"\)/);
  assert.match(app, /Timelineが空になる保存を安全のため中止しました/);
  assert.match(apiClient, /summaryFromRecord/);
  assert.match(apiClient, /createReleaseCopy/);
  assert.match(apiClient, /projectNumber: release\.projectNumber \|\| version \|\| ""/);
  assert.match(apiClient, /method: "DELETE"/);
  assert.match(apiClient, /\/v2\/categories/);
  assert.match(apiClient, /category\.scope === scope/);
  assert.match(apiClient, /APIサーバーのresourcesにcategoriesを追加してください/);
  assert.doesNotMatch(apiClient, /JSON\.stringify\(\{ \.\.\.input, id: 0 \}\)/);
  assert.match(html, /Release Hub \| リリース情報をひとつに/);
  assert.match(styles, /\.gantt-corner \{ position:sticky; top:0/);
  assert.match(styles, /\.gantt-axis \{ min-height:48px; position:sticky; top:0/);
  assert.match(styles, /\.gantt-label \{ min-height:56px; position:sticky; left:0/);
  assert.match(styles, /\.gantt-action-cell \{ min-height:56px; position:sticky; left:var\(--gantt-label-width\)/);
  for (const mode of ["現地", "リモート", "オンコール", "その他"]) {
    assert.match(styles, new RegExp(`\\.staffing-gantt-bar\\.mode-${mode}`));
    assert.match(styles, new RegExp(`\\.staffing-mode-option\\.mode-${mode}`));
  }
});

test("partial release updates preserve timeline and other detail arrays", async (context) => {
  const baseUrl = await startServer(context);
  const created = await createRelease(baseUrl);
  created.timeline = [{ id: 1, startAt: "2026-08-01T22:00", endAt: "2026-08-01T22:30", title: "本番デプロイ", owner: "山田", status: "未着手", plan: "本線" }];
  created.staffing = [{ id: 1, name: "山田", phone: "", startAt: "2026-08-01T21:00", endAt: "2026-08-02T01:00", location: "オンコール", note: "" }];
  const saved = (await saveRelease(baseUrl, created)).body;

  const approvalPatch = await patchRelease(baseUrl, saved.id, {
    approvals: [{ id: 1, title: "本番変更申請", category: "WF", owner: "山田", due: "2026-08-01", status: "未申請", url: "" }],
  });
  assert.equal(approvalPatch.response.status, 200);
  assert.equal(approvalPatch.body.timeline.length, 1);
  assert.equal(approvalPatch.body.timeline[0].title, "本番デプロイ");
  assert.equal(approvalPatch.body.staffing.length, 1);

  const reloaded = await requestJson(`${baseUrl}/v2/releases/${saved.id}`);
  assert.equal(reloaded.body.timeline.length, 1);
  assert.equal(reloaded.body.approvals.length, 1);
  assert.equal(reloaded.body.approvals[0].note, "");
});

test("release edit sessions expire after 30 minutes and only cover one release", async () => {
  const source = await readFile(new URL("../src/editSession.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  const { startEditSession, isEditSessionActive } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
  const start = 100_000;
  const session = startEditSession(1, start);
  assert.equal(isEditSessionActive(null, 1, start), false);
  assert.equal(isEditSessionActive(session, 2, start), false);
  assert.equal(isEditSessionActive(session, 1, start + 30 * 60 * 1000 - 1), true);
  assert.equal(isEditSessionActive(session, 1, start + 30 * 60 * 1000), false);
  const renewed = startEditSession(1, start + 20 * 60 * 1000);
  assert.equal(isEditSessionActive(renewed, 1, start + 30 * 60 * 1000), true);
});

test("timeline dependency edits update incoming and outgoing edges atomically", () => {
  const original = [{ id: 1, successorIds: [2, 4] }, { id: 2, successorIds: [3] }, { id: 3 }, { id: 4 }];
  const edited = setTimelineDependencies(original, 2, [4, 4], [3]);
  assert.deepEqual(edited.map((item) => item.successorIds ?? []), [[4], [3], [], [2]]);
  assert.deepEqual(original[0].successorIds, [2, 4]);
  assert.equal(setTimelineDependencies(original, 2, [3], [3]), null);
  assert.equal(setTimelineDependencies(original, 2, [2], []), null);
  assert.equal(setTimelineDependencies(original, 2, [999], []), null);
  assert.deepEqual(setTimelineDependencies(original, 2, [3], [1]).map((item) => item.successorIds ?? []), [[4], [1], [2], []]);
});

test("timeline dependencies persist and discard duplicate, dangling and cyclic edges", async (context) => {
  const baseUrl = await startServer(context);
  const created = await createRelease(baseUrl);
  const timeline = [
    { id: 1, successorIds: [2, 3, 2, 1, 999] },
    { id: 2, successorIds: [3] },
    { id: 3, successorIds: [1] },
    { id: 4 },
  ].map((item) => ({ title: "作業", startAt: "2026-08-01T22:00", endAt: "2026-08-01T22:30", ...item }));
  const saved = await patchRelease(baseUrl, created.id, { timeline });
  assert.equal(saved.response.status, 200);
  const reloaded = await requestJson(`${baseUrl}/v2/releases/${created.id}`);
  assert.deepEqual(reloaded.body.timeline.map((item) => item.successorIds), [[2, 3], [3], [], []]);
  const removed = await patchRelease(baseUrl, created.id, {
    timeline: reloaded.body.timeline.filter((item) => item.id !== 3),
  });
  assert.equal(removed.response.status, 200);
  assert.deepEqual(removed.body.timeline.map((item) => item.successorIds), [[2], [], []]);
});

test("timeline groups and membership persist with timeline order", async (context) => {
  const baseUrl = await startServer(context);
  const created = await createRelease(baseUrl);
  assert.deepEqual(created.timelineGroups, []);
  const timelineGroups = [{ id: 1, name: "GroupA" }, { id: 2, name: "GroupB" }];
  const work = { title: "作業", startAt: "2026-08-01T22:00", endAt: "2026-08-01T22:30" };
  const saved = await patchRelease(baseUrl, created.id, { timelineGroups, timeline: [
    { ...work, id: 2, groupId: 1, component: " APサーバ " }, { ...work, id: 1, groupId: 1, successorIds: [2] }, { ...work, id: 3, groupId: 999 },
  ] });
  assert.equal(saved.response.status, 200);
  const { body } = await requestJson(`${baseUrl}/v2/releases/${created.id}`);
  assert.deepEqual(body.timelineGroups, timelineGroups);
  assert.deepEqual(body.timeline.map(({ id, groupId }) => [id, groupId]), [[2, 1], [1, 1], [3, undefined]]);
  assert.deepEqual(body.timeline[1].successorIds, [2]);
  assert.deepEqual(body.timeline.map(({ component }) => component), ["APサーバ", "", ""]);
  const partial = await patchRelease(baseUrl, created.id, { approvals: [] });
  assert.deepEqual(partial.body.timelineGroups, timelineGroups);
  const renamed = await patchRelease(baseUrl, created.id, {
    timelineGroups: [timelineGroups[1], { id: 1, name: "事前準備" }],
  });
  assert.equal(renamed.response.status, 200);
  assert.deepEqual(renamed.body.timelineGroups.map((group) => group.id), [2, 1]);
  assert.equal(renamed.body.timelineGroups[1].name, "事前準備");
  assert.deepEqual(renamed.body.timeline, body.timeline);
});

test("group save detects when a compatible API silently drops a new group", async (context) => {
  const group = { id: 1, name: "GroupA" };
  const work = { id: 1, release: { id: 1 }, timeline: [], timelineGroups: [group] };
  let groupsInStorage;
  const server = createServer(async (request, response) => {
    for await (const chunk of request) { assert.ok(chunk.length); }
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ id: 1, release: { id: 1 }, timeline: [],
      timelineGroups: request.method === "GET" ? groupsInStorage : undefined }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const source = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const { outputText } = ts.transpileModule(source.replace("import.meta.env.VITE_API_BASE_URL", JSON.stringify(baseUrl)), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  const { saveReleaseWork } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
  await assert.rejects(saveReleaseWork(work, "timelineGroups"), /APIに作業グループが保存されませんでした/);
  groupsInStorage = [group];
  assert.deepEqual((await saveReleaseWork(work, "timelineGroups")).timelineGroups, [group]);
});

test("group name selects a stable color from the 30-color palette", async () => {
  const source = await readFile(new URL("../src/timelineGroups.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  const { timelineGroupHue } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
  assert.equal(timelineGroupHue(" GroupA "), timelineGroupHue("GroupA"));
  assert.equal(timelineGroupHue("ガント"), timelineGroupHue("カ\u3099ント"));
  assert.equal(new Set(Array.from({ length: 300 }, (_, i) => timelineGroupHue(`Group${i}`))).size, 30);
});

test("server state schedules persist consecutive and overnight intervals independently", async (context) => {
  const baseUrl = await startServer(context);
  const { id } = await createRelease(baseUrl);
  const periods = [
    { id: 1, component: "APサーバ", status: "PP停止", startAt: "2026-08-01T23:00", endAt: "2026-08-02T00:00" },
    { id: 2, component: "APサーバ", status: "PP起動", startAt: "2026-08-02T00:00", endAt: "2026-08-02T01:00" },
  ];
  const saved = await patchRelease(baseUrl, id, { serverStates: periods });
  assert.equal(saved.response.status, 200);
  assert.deepEqual(saved.body.serverStates, periods);
  const partial = await patchRelease(baseUrl, id, { approvals: [] });
  assert.deepEqual(partial.body.serverStates, periods);
  assert.deepEqual((await requestJson(`${baseUrl}/v2/releases/${id}`)).body.serverStates, periods);
  assert.deepEqual((await patchRelease(baseUrl, id, { serverStates: [] })).body.serverStates, []);
});

test("server state overlap allows adjacent ranges and different components", async () => {
  const source = await readFile(new URL("../src/serverStates.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  const { overlapsServerState } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
  const period = { id: 1, component: "AP", startAt: "2026-08-01T23:00", endAt: "2026-08-02T00:00" };
  assert.equal(overlapsServerState([period], { ...period, id: 2, component: "ap" }), true);
  assert.equal(overlapsServerState([period], { ...period, id: 2, startAt: period.endAt, endAt: "2026-08-02T01:00" }), false);
  assert.equal(overlapsServerState([period], { ...period, id: 2, component: "DB" }), false);
});

test("CSV exports all release sections and escapes free text", async () => {
  const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 };
  const asModule = (source) => `data:text/javascript;base64,${Buffer.from(ts.transpileModule(source, { compilerOptions }).outputText).toString("base64")}`;
  const groups = await readFile(new URL("../src/timelineGroups.ts", import.meta.url), "utf8");
  const csv = await readFile(new URL("../src/releaseCsv.ts", import.meta.url), "utf8");
  const { buildReleaseCsv } = await import(asModule(csv.replace('"./timelineGroups"', JSON.stringify(asModule(groups)))));
  const seed = JSON.parse(await readFile(new URL("../server/seed.json", import.meta.url), "utf8"));
  const work = Array.isArray(seed) ? seed[0] : seed.releases[0];
  work.timeline[0].content = '停止,再開\n"確認"';
  work.timeline[0].title = "=1+1";
  work.timelineGroups = [{ id: 1, name: "GroupA" }];
  work.timeline[0].groupId = 1;
  const result = buildReleaseCsv(work);
  assert.equal(result.charCodeAt(0), 0xfeff);
  for (const kind of ["リリース", "作業グループ", "作業明細", "サーバ状態", "当日体制", "申請物", "関連リンク"]) {
    assert.ok(result.includes(`"${kind}","`), kind);
  }
  assert.ok(result.includes('"PP停止"'));
  assert.ok(result.includes('"GroupA-1"'));
  assert.ok(result.includes('"停止,再開\n""確認"""'));
  assert.ok(result.includes(`"'=1+1"`));
});

test("GitHub Pages workflow builds the demo with required deployment settings", async () => {
  const workflow = await readFile(new URL("../.github/workflows/pages.yml", import.meta.url), "utf8");
  assert.match(workflow, /branches: \[main\]/);
  assert.match(workflow, /pages: write/);
  assert.match(workflow, /id-token: write/);
  assert.match(workflow, /VITE_BASE_PATH: \/release-hub\//);
  assert.match(workflow, /VITE_DEMO_MODE: "true"/);
  assert.match(workflow, /actions\/upload-pages-artifact@v4/);
  assert.match(workflow, /actions\/deploy-pages@v4/);
  assert.match(workflow, /needs: build/);
});

test("project documentation covers current product, API, design, and acceptance tests", async () => {
  const [readme, requirements, design, api, testSpec] = await Promise.all([
    readFile(new URL("../README.md", import.meta.url), "utf8"),
    readFile(new URL("../docs/requirements.md", import.meta.url), "utf8"),
    readFile(new URL("../docs/basic-design.md", import.meta.url), "utf8"),
    readFile(new URL("../docs/api-spec.md", import.meta.url), "utf8"),
    readFile(new URL("../docs/test-spec.md", import.meta.url), "utf8"),
  ]);
  for (const path of ["docs/requirements.md", "docs/basic-design.md", "docs/api-spec.md", "docs/test-spec.md"]) assert.match(readme, new RegExp(path));
  for (const term of ["SystemID", "コンチプラン", "表示範囲外", "VITE_DEMO_MODE", "申請種別管理", "scope=approval"]) assert.match(requirements, new RegExp(term));
  for (const term of ["mermaid", "release.json", "GitLab CI", "GitHub Actions"]) assert.match(design, new RegExp(term));
  for (const endpoint of ["GET /health", "GET /v2/releases", "POST /v2/releases", "PUT /v2/releases/:id", "GET /v2/categories", "POST /v2/categories"]) assert.match(api, new RegExp(endpoint));
  for (const testId of ["FT-020", "FT-046", "API-007", "MIG-006", "NFT-008"]) assert.match(testSpec, new RegExp(testId));
});

test("development command starts both the SPA and v2-compatible local API", async () => {
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const devScript = await readFile(new URL("../scripts/dev.mjs", import.meta.url), "utf8");
  assert.equal(packageJson.scripts.dev, "node scripts/dev.mjs");
  assert.equal(packageJson.scripts["dev:web"], "vite");
  assert.match(devScript, /server\/main\.mjs/);
  assert.match(devScript, /PORT: process\.env\.PORT \|\| "4174"/);
  assert.match(devScript, /node_modules\/vite\/bin\/vite\.js/);
});

test("v2-compatible local API migrates legacy time-only details across midnight", async (context) => {
  const baseUrl = await startServer(context);
  const created = await createRelease(baseUrl, { projectNumber: "" });
  assert.equal(created.release.projectNumber, "");
  delete created.release.systemId;
  created.timeline.push(
    { id: 1, time: "23:50", endTime: "00:10", title: "デプロイ", owner: "山田", status: "完了" },
    { id: 2, time: "00:15", endTime: "00:45", title: "翌日確認", owner: "山田", status: "未着手" },
  );
  created.staffing.push({ id: 1, name: "佐藤", startTime: "21:00", endTime: "01:00", location: "名古屋", note: "現地対応" });

  const { response, body: saved } = await saveRelease(baseUrl, created);
  assert.equal(response.status, 200);
  assert.deepEqual(saved.timeline.map(({ startAt, endAt }) => [startAt, endAt]), [
    ["2026-08-01T23:50", "2026-08-02T00:10"],
    ["2026-08-02T00:15", "2026-08-02T00:45"],
  ]);
  assert.equal(saved.timeline[0].plan, "本線");
  assert.equal(saved.timeline[0].kind, "作業");
  assert.equal(saved.timeline[0].content, "");
  assert.equal(saved.staffing[0].startAt, "2026-08-01T21:00");
  assert.equal(saved.staffing[0].endAt, "2026-08-02T01:00");
  assert.equal(saved.staffing[0].phone, "");
  assert.equal(saved.staffing[0].workMode, "現地");
  assert.equal(saved.release.systemId, "未設定");
  assert.equal(saved.timeline[0].actualStartAt, "");
  assert.equal(saved.timeline[0].actualEndAt, "");
  assert.equal("time" in saved.timeline[0], false);
  assert.equal("startTime" in saved.staffing[0], false);
});

test("v2-compatible local API migrates legacy release version to project number", async (context) => {
  const baseUrl = await startServer(context);
  const created = await createRelease(baseUrl, { projectNumber: undefined, version: "v1.3.0" });
  assert.equal(created.release.projectNumber, "v1.3.0");
  assert.equal("version" in created.release, false);
});

test("v2-compatible local API persists release records and work edits", async (context) => {
  const baseUrl = await startServer(context);
  const initial = await requestJson(`${baseUrl}/v2/releases`);
  assert.equal(initial.response.status, 200);
  assert.equal(initial.body[0].id, 1);
  assert.equal(initial.body[0].release.name, "決済基盤アップデート");
  assert.equal(initial.body[0].release.systemId, "PAYMENT");

  const created = await createRelease(baseUrl);
  created.timeline = [
    { id: 1, startAt: "2026-08-01T22:00", endAt: "2026-08-01T22:30", actualStartAt: "2026-08-01T22:05", actualEndAt: "2026-08-01T22:42", title: "本番デプロイ", owner: "山田", status: "完了", plan: "本線", kind: "作業", resourceLinkId: 1 },
    { id: 2, startAt: "2026-08-01T22:30", endAt: "2026-08-01T23:00", title: "切り戻し判定", content: "申請の回付状態を確認", owner: "佐藤", status: "未着手", plan: "コンチプラン", kind: "申請物", approvalId: 1 },
  ];
  created.staffing = [{ id: 1, name: "佐藤", phone: "090-1111-2222", startAt: "2026-08-01T21:00", endAt: "2026-08-02T01:00", workMode: "オンコール", location: "オンコール", note: "一次連絡先" }];
  created.approvals = [{ id: 1, title: "本番変更申請", owner: "佐藤", due: "2026-08-01", status: "申請中", url: "" }];
  created.links = [{ id: 1, title: "本番手順書", category: "手順書", description: "初版", url: "" }];
  let saved = (await saveRelease(baseUrl, created)).body;

  saved.release.name = "会員基盤リリース（更新）";
  saved.release.systemId = "MEMBER-CORE";
  saved.release.status = "進行中";
  saved.release.manager = "佐藤";
  saved.timeline.reverse();
  saved.staffing[0].phone = "090-3333-4444";
  saved.approvals[0] = { ...saved.approvals[0], title: "本番変更申請（更新）", status: "結了済" };
  saved.links[0] = { ...saved.links[0], description: "改訂版", url: "https://example.com/runbook/v2" };
  const update = await saveRelease(baseUrl, saved);
  assert.equal(update.response.status, 200);
  assert.equal(update.body.release.updatedBy, "山田");

  const reloaded = await requestJson(`${baseUrl}/v2/releases/${created.release.id}`);
  assert.equal(reloaded.response.status, 200);
  assert.equal(reloaded.body.release.name, "会員基盤リリース（更新）");
  assert.equal(reloaded.body.release.systemId, "MEMBER-CORE");
  assert.equal(reloaded.body.release.status, "進行中");
  assert.equal(reloaded.body.release.manager, "佐藤");
  assert.deepEqual(reloaded.body.timeline.map((item) => item.id), [2, 1]);
  assert.equal(reloaded.body.timeline[0].plan, "コンチプラン");
  assert.equal(reloaded.body.timeline[0].kind, "申請物");
  assert.equal(reloaded.body.timeline[0].content, "申請の回付状態を確認");
  assert.equal(reloaded.body.timeline[0].approvalId, 1);
  assert.equal(reloaded.body.timeline[1].actualStartAt, "2026-08-01T22:05");
  assert.equal(reloaded.body.timeline[1].actualEndAt, "2026-08-01T22:42");
  assert.equal(reloaded.body.timeline[1].resourceLinkId, 1);
  assert.equal(reloaded.body.staffing[0].phone, "090-3333-4444");
  assert.equal(reloaded.body.staffing[0].workMode, "オンコール");
  assert.equal(reloaded.body.approvals[0].title, "本番変更申請（更新）");
  assert.equal(reloaded.body.approvals[0].status, "結了済");
  assert.equal(reloaded.body.links[0].description, "改訂版");
  assert.equal(reloaded.body.links[0].url, "https://example.com/runbook/v2");

  const records = await requestJson(`${baseUrl}/v2/releases`);
  const record = records.body.find((item) => item.id === created.release.id);
  assert.equal(record.release.status, "進行中");
  assert.equal(record.release.systemId, "MEMBER-CORE");
});

test("v2-compatible local API manages scoped categories", async (context) => {
  const baseUrl = await startServer(context);
  const initial = await requestJson(`${baseUrl}/v2/categories`);
  assert.equal(initial.response.status, 200);
  assert.deepEqual(initial.body.map((category) => category.name), ["資源配布", "WF"]);
  assert.deepEqual(initial.body.map((category) => category.scope), ["approval", "approval"]);

  const created = await requestJson(`${baseUrl}/v2/categories`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ scope: "resource-link", name: "監視", description: "監視ツール" }),
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.body.id, 3);

  const updated = await requestJson(`${baseUrl}/v2/categories/${created.body.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...created.body, name: "監視・ログ", description: "監視とログ確認" }),
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.body.name, "監視・ログ");
  assert.equal(updated.body.scope, "resource-link");

  const deleted = await requestJson(`${baseUrl}/v2/categories/${created.body.id}`, { method: "DELETE" });
  assert.equal(deleted.response.status, 200);
  assert.equal((await requestJson(`${baseUrl}/v2/categories`)).body.length, 2);
  assert.equal((await requestJson(`${baseUrl}/v2/categories/${created.body.id}`, { method: "DELETE" })).response.status, 404);
});

test("v2-compatible local API migrates legacy approval categories into scoped categories", async (context) => {
  const baseUrl = await startServer(context, (dataDir) => writeFile(join(dataDir, "approval-categories.json"), JSON.stringify([{ id: 7, name: "旧WF", description: "旧マスタ" }]), "utf8"));
  const categories = await requestJson(`${baseUrl}/v2/categories`);
  assert.equal(categories.response.status, 200);
  assert.deepEqual(categories.body, [{ id: 7, scope: "approval", name: "旧WF", description: "旧マスタ" }]);
});

test("v2-compatible local API rejects invalid mutations and reports missing resources", async (context) => {
  const baseUrl = await startServer(context);
  const created = await createRelease(baseUrl);
  created.id = 999;
  const mismatchedUpdate = await requestJson(`${baseUrl}/v2/releases/${created.release.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(created),
  });
  assert.equal(mismatchedUpdate.response.status, 400);

  const deleted = await requestJson(`${baseUrl}/v2/releases/${created.release.id}`, { method: "DELETE" });
  assert.equal(deleted.response.status, 200);
  assert.equal(deleted.body.id, created.release.id);
  assert.equal((await requestJson(`${baseUrl}/v2/releases/${created.release.id}`)).response.status, 404);
  assert.equal((await requestJson(`${baseUrl}/v2/releases/${created.release.id}`, { method: "DELETE" })).response.status, 404);

  const missing = await requestJson(`${baseUrl}/v2/releases/9999`);
  assert.equal(missing.response.status, 404);
  const unsupported = await requestJson(`${baseUrl}/v2/releases`, { method: "DELETE" });
  assert.equal(unsupported.response.status, 405);
  const health = await requestJson(`${baseUrl}/health`);
  assert.deepEqual(health.body, { status: "ok", version: 2 });
});

test("migration command converts the legacy database into v2 release records", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "release-hub-migration-"));
  const legacy = {
    releases: [{
      release: { id: 7, systemId: "LEGACY", name: "旧作業" },
      timeline: [], staffing: [], approvals: [], links: [],
    }],
  };
  await writeFile(join(dataDir, "release.json"), JSON.stringify(legacy), "utf8");
  const child = spawn(process.execPath, ["scripts/migrate-data.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, DATA_DIR: dataDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const { code, errors } = await new Promise((resolve) => {
    let errors = "";
    child.stderr.on("data", (chunk) => { errors += String(chunk); });
    child.once("exit", (code) => resolve({ code, errors }));
  });
  assert.equal(code, 0, errors);
  const records = JSON.parse(await readFile(join(dataDir, "releases.json"), "utf8"));
  assert.equal(records.length, 1);
  assert.equal(records[0].id, 7);
  assert.equal(records[0].release.id, 7);
  assert.equal(records[0].release.systemId, "LEGACY");
});
