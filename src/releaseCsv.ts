import type { ReleaseWork } from "./types";
import { timelineNumbers, timelineSections } from "./timelineGroups";

const columns = [
  "レコード種別", "リリースID", "リリース作業名", "SystemID", "プロジェクト番号", "環境", "リリース日時",
  "明細ID", "項番", "名称", "対象コンポーネント", "種別", "状態", "区分", "グループ",
  "担当者", "予定開始", "予定終了", "実績開始", "実績終了", "期限", "電話番号", "場所", "URL",
  "内容・備考", "後続作業ID", "申請物ID", "関連リンクID",
] as const;

type CsvRow = Partial<Record<(typeof columns)[number], string | number>>;

function csvCell(value: string | number = "") {
  // Spreadsheet apps may interpret quoted text cells as formulas.
  const text = typeof value === "string" && /^[\t\r\n]|^[\s\uFEFF]*[=+\-@＝＋－＠]/u.test(value) ? `'${value}` : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

export function buildReleaseCsv(work: ReleaseWork) {
  const { release } = work;
  const groups = work.timelineGroups ?? [];
  const sections = timelineSections(work.timeline, groups);
  const numbers = timelineNumbers(sections);
  const releaseColumns: CsvRow = {
    リリースID: release.id, リリース作業名: release.name, SystemID: release.systemId,
    プロジェクト番号: release.projectNumber, 環境: release.environment, リリース日時: release.releaseDate,
  };
  const rows: CsvRow[] = [
    { レコード種別: "リリース", 名称: release.name, 状態: release.status, 担当者: release.manager },
    ...groups.map((group): CsvRow => ({ レコード種別: "作業グループ", 明細ID: group.id, 名称: group.name })),
    ...sections.flatMap((section) => section.items.map((item): CsvRow => ({
      レコード種別: "作業明細", 明細ID: item.id, 項番: numbers.get(item.id), 名称: item.title,
      対象コンポーネント: item.component, 種別: item.kind ?? "作業", 状態: item.status, 区分: item.plan,
      グループ: section.id === null ? undefined : section.name, 担当者: item.owner,
      予定開始: item.startAt, 予定終了: item.endAt, 実績開始: item.actualStartAt, 実績終了: item.actualEndAt,
      "内容・備考": item.content, 後続作業ID: item.successorIds?.join(" / "), 申請物ID: item.approvalId, 関連リンクID: item.resourceLinkId,
    }))),
    ...(work.serverStates ?? []).map((item): CsvRow => ({
      レコード種別: "サーバ状態", 明細ID: item.id, 対象コンポーネント: item.component, 状態: item.status,
      予定開始: item.startAt, 予定終了: item.endAt,
    })),
    ...work.staffing.map((item): CsvRow => ({
      レコード種別: "当日体制", 明細ID: item.id, 担当者: item.name, 種別: item.workMode,
      予定開始: item.startAt, 予定終了: item.endAt, 電話番号: item.phone, 場所: item.location, "内容・備考": item.note,
    })),
    ...work.approvals.map((item): CsvRow => ({
      レコード種別: "申請物", 明細ID: item.id, 名称: item.title, 種別: item.category, 担当者: item.owner,
      状態: item.status, 期限: item.due, URL: item.url, "内容・備考": item.note,
    })),
    ...work.links.map((item): CsvRow => ({
      レコード種別: "関連リンク", 明細ID: item.id, 名称: item.title, 種別: item.category,
      URL: item.url, "内容・備考": [item.description, item.note].filter(Boolean).join("\n"),
    })),
  ];
  return "\uFEFF" + [columns.map(csvCell).join(","), ...rows.map((row) => {
    const record = { ...releaseColumns, ...row };
    return columns.map((column) => csvCell(record[column])).join(",");
  })].join("\r\n") + "\r\n";
}

export function downloadReleaseCsv(work: ReleaseWork) {
  const url = URL.createObjectURL(new Blob([buildReleaseCsv(work)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `release-${work.release.id}.csv`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
