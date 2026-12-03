import type { ReleaseWork } from "./types";

export const sampleWork: ReleaseWork = {
  release: {
    id: 1,
    systemId: "PAYMENT",
    name: "決済基盤アップデート",
    projectNumber: "PJ-2026-024",
    releaseDate: "2026-07-24 22:00",
    environment: "Production",
    status: "準備中",
    manager: "田中",
    updatedBy: "Release Team",
    updatedAt: "",
  },
  timeline: [
    { id: 1, startAt: "2026-07-24T21:30", endAt: "2026-07-24T22:00", actualStartAt: "2026-07-24T21:32", actualEndAt: "2026-07-24T22:04", title: "リリース開始判定", content: "判定票を確認し、関係者から開始承認を得る", owner: "田中", status: "完了", plan: "本線", kind: "申請物", approvalId: 1 },
    { id: 2, startAt: "2026-07-24T22:00", endAt: "2026-07-24T22:10", title: "メンテナンスモード切替", content: "利用者向け画面をメンテナンス表示へ切り替える", owner: "佐藤", status: "未着手", plan: "本線", kind: "作業", resourceLinkId: 1, successorIds: [3] },
    { id: 3, startAt: "2026-07-24T22:10", endAt: "2026-07-24T22:30", title: "アプリケーションデプロイ", component: "APサーバ", content: "本番環境へ承認済み資材を配布する", owner: "鈴木", status: "未着手", plan: "本線" },
    { id: 4, startAt: "2026-07-24T22:30", endAt: "2026-07-24T23:00", title: "疎通・業務動作確認", content: "主要APIと画面の正常性を確認する", owner: "QAチーム", status: "未着手", plan: "本線" },
    { id: 5, startAt: "2026-07-24T23:00", endAt: "2026-07-24T23:15", title: "完了判定・周知", content: "結果を記録して関係者へ完了を連絡する", owner: "田中", status: "未着手", plan: "本線" },
  ],
  timelineGroups: [],
  serverStates: [
    { id: 1, component: "APサーバ", status: "PP停止", startAt: "2026-07-24T22:00", endAt: "2026-07-24T22:30" },
    { id: 2, component: "APサーバ", status: "PP起動", startAt: "2026-07-24T22:30", endAt: "2026-07-24T23:00" },
  ],
  staffing: [
    { id: 1, name: "佐藤", phone: "090-1234-5678", startAt: "2026-07-24T09:00", endAt: "2026-07-24T17:00", workMode: "現地", location: "名古屋", note: "現地対応" },
    { id: 2, name: "田中", phone: "080-1234-5678", startAt: "2026-07-24T21:00", endAt: "2026-07-25T01:00", workMode: "オンコール", location: "オンコール", note: "一次連絡先" },
  ],
  approvals: [
    { id: 1, title: "本番変更申請", category: "WF", owner: "田中", due: "2026-07-22", status: "結了済", url: "#", note: "CAB承認済み" },
    { id: 2, title: "メンテナンス告知", category: "資源配布", owner: "佐藤", due: "2026-07-23", status: "回付済", url: "#", note: "掲載内容を運用チーム確認中" },
    { id: 3, title: "リリース判定票", owner: "鈴木", due: "2026-07-24", status: "未申請", url: "", note: "" },
  ],
  links: [
    { id: 1, title: "本番リリース手順書", description: "デプロイから確認までの標準手順", category: "手順書", url: "#", note: "当日は最新版を利用" },
    { id: 2, title: "切り戻し手順", description: "障害発生時の復旧フロー", category: "緊急時", url: "#", note: "" },
    { id: 3, title: "監視ダッシュボード", description: "メトリクスとログを確認", category: "監視", url: "#", note: "本番テナントを選択" },
    { id: 4, title: "リリースチケット", description: "変更内容・レビュー履歴", category: "チケット", url: "#", note: "" },
  ],
};
