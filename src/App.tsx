import { type CSSProperties, type DragEvent, type FormEvent, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createsDependencyCycle, normalizeDependencies, setTimelineDependencies } from "../server/timeline-dependencies.mjs";
import { GanttDependencyLayer, useGanttDependencies } from "./GanttDependencies";
import { createCategory, createReleaseCopy, createReleaseWork, deleteCategory, deleteReleaseWork, fetchCategories, fetchReleaseSummaries, fetchReleaseWork, saveCategory, saveReleaseWork, type ReleaseWorkSection } from "./api";
import { sampleWork } from "./sampleData";
import type { ApprovalItem, ApprovalStatus, Category, CreateReleaseInput, ReleaseSummary, ReleaseWork, ResourceLink, ServerStatePeriod, StaffingAssignment, StaffingMode, TimelineGroup, TimelineItem, TimelineKind, TimelinePlan, TimelineStatus } from "./types";
import { downloadReleaseCsv } from "./releaseCsv";
import { overlapsServerState, serverStateLanes } from "./serverStates";
import { isEditSessionActive, startEditSession, type EditSession } from "./editSession";
import { timelineGroupHue, timelineNumbers, timelineSections } from "./timelineGroups";

type ModalType = "work" | "staffing" | "serverState" | "timeline" | "timelineGroup" | "approval" | "link";
type PreviewItem = { type: "timeline"; item: TimelineItem } | { type: "staffing"; item: StaffingAssignment } | { type: "approval"; item: ApprovalItem } | { type: "link"; item: ResourceLink } | { type: "serverState"; item: ServerStatePeriod };
type EditTarget =
  | { type: "work"; item: ReleaseWork["release"] }
  | { type: "timeline"; item: TimelineItem }
  | { type: "timelineGroup"; item: TimelineGroup }
  | { type: "staffing"; item: StaffingAssignment }
  | { type: "serverState"; item: ServerStatePeriod }
  | { type: "approval"; item: ApprovalItem }
  | { type: "link"; item: ResourceLink };
type DetailTarget = Exclude<EditTarget, { type: "work" | "timelineGroup" }>;
const demoMode = import.meta.env.VITE_DEMO_MODE === "true";
const sampleApprovalCategories: Category[] = [
  { id: 1, scope: "approval", name: "資源配布", description: "サーバー、ストレージ、アカウントなどの資源配布に関する申請" },
  { id: 2, scope: "approval", name: "WF", description: "社内ワークフローで回付する申請" },
];

function nextId(items: Array<{ id: number }>) {
  return items.reduce((largest, item) => Math.max(largest, item.id), 0) + 1;
}

function toSummary(work: ReleaseWork): ReleaseSummary {
  const done = work.timeline.filter((item) => item.status === "完了").length;
  return {
    ...work.release,
    systemId: work.release.systemId || "未設定",
    progress: work.timeline.length ? Math.round((done / work.timeline.length) * 100) : 0,
    timelineCount: work.timeline.length,
    approvalCount: work.approvals.length,
  };
}

function normalizeSummary(item: ReleaseSummary): ReleaseSummary {
  return { ...item, systemId: item.systemId || "未設定" };
}

function normalizeApprovalStatus(status: string): ApprovalStatus {
  if (status === "承認済み") return "結了済";
  return (["未申請", "申請中", "回付済", "結了済"] as ApprovalStatus[]).includes(status as ApprovalStatus) ? status as ApprovalStatus : "未申請";
}

function normalizeDueDate(due: string, releaseDate: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(due)) return due;
  const legacy = due.match(/^(\d{1,2})\/(\d{1,2})$/);
  const year = releaseDate.match(/^(\d{4})/)?.[1];
  return legacy && year ? `${year}-${legacy[1].padStart(2, "0")}-${legacy[2].padStart(2, "0")}` : "";
}

function normalizeStaffingMode(mode?: string, location = ""): StaffingMode {
  if ((["現地", "リモート", "オンコール", "その他"] as StaffingMode[]).includes(mode as StaffingMode)) return mode as StaffingMode;
  if (/オンコール/i.test(location)) return "オンコール";
  if (/リモート|在宅/i.test(location)) return "リモート";
  return "現地";
}

function staffingModeIcon(mode: StaffingMode) {
  return mode === "現地" ? "⌂" : mode === "リモート" ? "⌁" : mode === "オンコール" ? "☏" : "◇";
}

function normalizeWork(work: ReleaseWork): ReleaseWork {
  return {
    ...work,
    release: { ...work.release, systemId: work.release.systemId || "未設定" },
    timelineGroups: Array.isArray(work.timelineGroups) ? work.timelineGroups : [],
    timeline: normalizeDependencies((work.timeline || []).map((item) => ({
      ...item,
      content: item.content || "",
      component: typeof item.component === "string" ? item.component.trim() : "",
      kind: item.kind || "作業",
      approvalId: item.kind === "申請物" && Number.isInteger(item.approvalId) ? item.approvalId : undefined,
      resourceLinkId: (item.kind || "作業") === "作業" && Number.isInteger(item.resourceLinkId) ? item.resourceLinkId : undefined,
    }))),
    staffing: (work.staffing || []).map((item) => ({ ...item, workMode: normalizeStaffingMode(item.workMode, item.location) })),
    serverStates: Array.isArray(work.serverStates) ? work.serverStates : [],
    approvals: (work.approvals || []).map((item) => ({ ...item, category: item.category || "", due: normalizeDueDate(item.due, work.release.releaseDate), status: normalizeApprovalStatus(item.status), note: item.note || "" })),
    links: (work.links || []).map((item) => ({ ...item, note: item.note || "" })),
  };
}

type HistoryMode = "push" | "replace" | "none";

function releaseIdFromUrl() {
  const value = new URL(window.location.href).searchParams.get("release");
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function approvalCategoryAdminFromUrl() {
  return new URL(window.location.href).searchParams.get("view") === "approval-categories";
}

function systemFilterFromUrl() {
  return new URL(window.location.href).searchParams.get("systemid")?.trim() ?? "";
}

function updateReleaseUrl(id: number | null, mode: Exclude<HistoryMode, "none">) {
  const url = new URL(window.location.href);
  url.searchParams.delete("view");
  if (id === null) url.searchParams.delete("release");
  else url.searchParams.set("release", String(id));
  window.history[mode === "push" ? "pushState" : "replaceState"]({}, "", url);
}

function updateApprovalCategoryAdminUrl(mode: Exclude<HistoryMode, "none">) {
  const url = new URL(window.location.href);
  url.searchParams.delete("release");
  url.searchParams.set("view", "approval-categories");
  window.history[mode === "push" ? "pushState" : "replaceState"]({}, "", url);
}

function shiftDate(value: string, days: number) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return value;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
  return date.toISOString().slice(0, 10);
}

function buildReleaseCopy(source: ReleaseWork, input: CreateReleaseInput): ReleaseWork {
  const sourceDay = Date.parse(`${source.release.releaseDate.slice(0, 10)}T00:00:00Z`);
  const targetDay = Date.parse(`${input.releaseDate.slice(0, 10)}T00:00:00Z`);
  const dayDelta = Number.isFinite(sourceDay) && Number.isFinite(targetDay) ? Math.round((targetDay - sourceDay) / 86_400_000) : 0;
  const minuteDelta = toMinutes(input.releaseDate.replace(" ", "T")) - toMinutes(source.release.releaseDate.replace(" ", "T"));
  const shiftDateTime = (value: string) => value ? fromMinutes(toMinutes(value) + minuteDelta) : "";
  return {
    release: { id: 0, ...input, status: "準備中", updatedBy: input.manager, updatedAt: new Date().toISOString() },
    timelineGroups: source.timelineGroups?.map((group) => ({ ...group })) ?? [],
    timeline: source.timeline.map((item) => ({ ...item, startAt: shiftDateTime(item.startAt), endAt: shiftDateTime(item.endAt), actualStartAt: "", actualEndAt: "", status: "未着手" })),
    staffing: source.staffing.map((item) => ({ ...item, startAt: shiftDateTime(item.startAt), endAt: shiftDateTime(item.endAt) })),
    serverStates: source.serverStates?.map((item) => ({ ...item, startAt: shiftDateTime(item.startAt), endAt: shiftDateTime(item.endAt) })) ?? [],
    approvals: source.approvals.map((item) => ({ ...item, due: shiftDate(item.due, dayDelta), status: "未申請", url: "" })),
    links: source.links.map((item) => ({ ...item })),
  };
}

export default function App() {
  const [showSplash, setShowSplash] = useState(() => sessionStorage.getItem("release-hub-splash-seen") !== "1");
  const [summaries, setSummaries] = useState<ReleaseSummary[]>([toSummary(sampleWork)]);
  const [demoWorks, setDemoWorks] = useState<ReleaseWork[]>([sampleWork]);
  const demoWorksRef = useRef(demoWorks);
  demoWorksRef.current = demoWorks;
  const [selected, setSelected] = useState<ReleaseWork | null>(null);
  const selectedRef = useRef<ReleaseWork | null>(selected);
  selectedRef.current = selected;
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const latestSaveIdRef = useRef(0);
  const pendingSaveCountRef = useRef(0);
  const [adminOpen, setAdminOpen] = useState(false);
  const [approvalCategories, setApprovalCategories] = useState<Category[]>(demoMode ? sampleApprovalCategories : []);
  const [categorySaving, setCategorySaving] = useState(false);
  const [categoryError, setCategoryError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [formError, setFormError] = useState("");
  const [modal, setModal] = useState<ModalType | null>(null);
  const [addedGroup, setAddedGroup] = useState<{ releaseId: number; groupId: number } | null>(null);
  const [editTarget, setEditTarget] = useState<EditTarget | null>(null);
  const [preview, setPreview] = useState<PreviewItem | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [detailDeleteTarget, setDetailDeleteTarget] = useState<DetailTarget | null>(null);
  const [copyOpen, setCopyOpen] = useState(false);
  const [editSession, setEditSession] = useState<EditSession | null>(null);
  const editSessionRef = useRef<EditSession | null>(null);
  const editRequestRef = useRef(0);
  const [startingEdit, setStartingEdit] = useState(false);
  const [editNotice, setEditNotice] = useState("");
  const editable = isEditSessionActive(editSession, selected?.release.id);

  const leaveEditMode = useCallback((notice = "") => {
    editRequestRef.current += 1;
    editSessionRef.current = null;
    setEditSession(null);
    setStartingEdit(false);
    setEditNotice(notice);
    setModal(null);
    setEditTarget(null);
    setFormError("");
    setPreview(null);
    setCopyOpen(false);
    setDeleteConfirmOpen(false);
    setDetailDeleteTarget(null);
  }, []);

  useEffect(() => {
    if (!editSession) return;
    const expire = () => {
      if (editSessionRef.current === editSession && Date.now() >= editSession.expiresAt) {
        leaveEditMode("30分間保存がなかったため、読み取り専用に戻りました。");
      }
    };
    const timer = window.setTimeout(expire, Math.max(0, editSession.expiresAt - Date.now()));
    document.addEventListener("visibilitychange", expire);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [editSession, leaveEditMode]);

  function renewEditing(releaseId: number) {
    if (!isEditSessionActive(editSessionRef.current, releaseId)) return;
    const session = startEditSession(releaseId);
    editSessionRef.current = session;
    setEditSession(session);
  }

  function canWrite(releaseId = selectedRef.current?.release.id) {
    if (isEditSessionActive(editSessionRef.current, releaseId)) return true;
    if (editSessionRef.current) leaveEditMode("編集の有効時間が過ぎたため、読み取り専用に戻りました。");
    return false;
  }

  async function beginEditing() {
    const id = selectedRef.current?.release.id;
    if (!id || loading || saving || startingEdit || pendingSaveCountRef.current > 0) return;
    const requestId = ++editRequestRef.current;
    setStartingEdit(true);
    setEditNotice("");
    try {
      const work = demoMode ? demoWorksRef.current.find((item) => item.release.id === id) : await fetchReleaseWork(id);
      if (editRequestRef.current !== requestId || selectedRef.current?.release.id !== id) return;
      if (!work) throw new Error("対象の作業が見つかりません。");
      const latest = normalizeWork(work);
      selectedRef.current = latest;
      setSelected(latest);
      setSummaries((current) => current.map((summary) => summary.id === id ? toSummary(latest) : summary));
      setError("");
      setPreview(null);
      const session = startEditSession(id);
      editSessionRef.current = session;
      setEditSession(session);
    } catch (reason) {
      if (editRequestRef.current === requestId) {
        const message = reason instanceof Error ? reason.message : "作業を更新できませんでした。";
        setEditNotice(`最新データを取得できませんでした。読み取り専用のままです。 ${message}`);
      }
    } finally {
      if (editRequestRef.current === requestId) setStartingEdit(false);
    }
  }

  useEffect(() => {
    if (modal || !addedGroup || selected?.release.id !== addedGroup.releaseId) return;
    const heading = document.getElementById(`timeline-group-${addedGroup.groupId}`);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "nearest", inline: "nearest" });
    setAddedGroup(null);
  }, [addedGroup, modal, selected?.release.id]);

  const loadSummaries = useCallback(async () => {
    setLoading(true);
    if (demoMode) {
      setLoading(false);
      return;
    }
    try {
      setSummaries((await fetchReleaseSummaries()).map(normalizeSummary));
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "作業一覧を読み込めませんでした");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummaries();
    if (!demoMode) void fetchCategories("approval").then((categories) => { setApprovalCategories(categories); setCategoryError(""); }).catch((reason) => {
      setApprovalCategories([]);
      setCategoryError(reason instanceof Error ? reason.message : "申請種別を読み込めませんでした");
    });
  }, [loadSummaries]);

  useEffect(() => {
    const showFromUrl = () => {
      leaveEditMode();
      if (approvalCategoryAdminFromUrl()) {
        setSelected(null);
        setAdminOpen(true);
        return;
      }
      setAdminOpen(false);
      const id = releaseIdFromUrl();
      if (id === null) setSelected(null);
      else void openWork(id, "none");
    };
    showFromUrl();
    window.addEventListener("popstate", showFromUrl);
    return () => window.removeEventListener("popstate", showFromUrl);
  }, [leaveEditMode]);

  useEffect(() => {
    if (!showSplash) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => {
      sessionStorage.setItem("release-hub-splash-seen", "1");
      setShowSplash(false);
    }, reducedMotion ? 350 : 1800);
    return () => window.clearTimeout(timer);
  }, [showSplash]);

  async function openWork(id: number, historyMode: HistoryMode = "push") {
    leaveEditMode();
    setAdminOpen(false);
    setLoading(true);
    if (demoMode) {
      const work = demoWorksRef.current.find((item) => item.release.id === id);
      setSelected(work ? normalizeWork(work) : null);
      setError(work ? "" : "共有URLの作業が見つかりません");
      if (work && historyMode !== "none") updateReleaseUrl(id, historyMode);
      setLoading(false);
      window.scrollTo({ top: 0 });
      return;
    }
    try {
      setSelected(normalizeWork(await fetchReleaseWork(id)));
      if (historyMode !== "none") updateReleaseUrl(id, historyMode);
      setError("");
      window.scrollTo({ top: 0 });
    } catch (reason) {
      if (id === sampleWork.release.id) {
        setSelected(sampleWork);
        if (historyMode !== "none") updateReleaseUrl(id, historyMode);
      }
      setError(reason instanceof Error ? reason.message : "作業を読み込めませんでした");
    } finally {
      setLoading(false);
    }
  }

  function showList(historyMode: HistoryMode = "push") {
    leaveEditMode();
    setSelected(null);
    setAdminOpen(false);
    if (historyMode !== "none") updateReleaseUrl(null, historyMode);
    window.scrollTo({ top: 0 });
  }

  function showApprovalCategoryAdmin(historyMode: HistoryMode = "push") {
    leaveEditMode();
    setSelected(null);
    setAdminOpen(true);
    if (historyMode !== "none") updateApprovalCategoryAdminUrl(historyMode);
    window.scrollTo({ top: 0 });
  }

  async function addApprovalCategory(name: string, description: string) {
    const normalizedName = name.trim();
    if (approvalCategories.some((category) => category.name.toLocaleLowerCase("ja") === normalizedName.toLocaleLowerCase("ja"))) {
      setCategoryError("同じ名前の申請種別がすでに登録されています");
      return false;
    }
    if (demoMode) {
      const id = nextId(approvalCategories);
      setApprovalCategories((current) => [...current, { id, scope: "approval", name: normalizedName, description: description.trim() }]);
      setCategoryError("");
      return true;
    }
    setCategorySaving(true);
    try {
      const created = await createCategory({ scope: "approval", name: normalizedName, description: description.trim() });
      setApprovalCategories((current) => [...current, created]);
      setCategoryError("");
      return true;
    } catch (reason) {
      setCategoryError(reason instanceof Error ? reason.message : "申請種別を追加できませんでした");
      return false;
    } finally {
      setCategorySaving(false);
    }
  }

  async function updateApprovalCategory(category: Category) {
    const normalizedName = category.name.trim();
    if (approvalCategories.some((item) => item.id !== category.id && item.name.toLocaleLowerCase("ja") === normalizedName.toLocaleLowerCase("ja"))) {
      setCategoryError("同じ名前の申請種別がすでに登録されています");
      return false;
    }
    const nextCategory = { ...category, name: normalizedName, description: category.description.trim() };
    if (demoMode) {
      setApprovalCategories((current) => current.map((item) => item.id === category.id ? nextCategory : item));
      setCategoryError("");
      return true;
    }
    setCategorySaving(true);
    try {
      const saved = await saveCategory(nextCategory);
      setApprovalCategories((current) => current.map((item) => item.id === saved.id ? saved : item));
      setCategoryError("");
      return true;
    } catch (reason) {
      setCategoryError(reason instanceof Error ? reason.message : "申請種別を更新できませんでした");
      return false;
    } finally {
      setCategorySaving(false);
    }
  }

  async function removeApprovalCategory(id: number) {
    if (demoMode) {
      setApprovalCategories((current) => current.filter((category) => category.id !== id));
      setCategoryError("");
      return true;
    }
    setCategorySaving(true);
    try {
      await deleteCategory(id);
      setApprovalCategories((current) => current.filter((category) => category.id !== id));
      setCategoryError("");
      return true;
    } catch (reason) {
      setCategoryError(reason instanceof Error ? reason.message : "申請種別を削除できませんでした");
      return false;
    } finally {
      setCategorySaving(false);
    }
  }

  async function commit(nextWork: ReleaseWork, section: ReleaseWorkSection, allowEmptyTimeline = false): Promise<string | null> {
    if (!canWrite(nextWork.release.id)) return "読み取り専用です。「更新して編集」から編集を開始してください。";
    const previous = selectedRef.current;
    if (!previous || previous.release.id !== nextWork.release.id) return "作業が切り替わったため保存できませんでした。";
    const consolidated: ReleaseWork = section === "release" ? { ...previous, release: nextWork.release }
      : section === "timeline" ? { ...previous, timeline: nextWork.timeline }
        : section === "timelineGroups" ? { ...previous, timelineGroups: nextWork.timelineGroups }
        : section === "staffing" ? { ...previous, staffing: nextWork.staffing }
          : section === "serverStates" ? { ...previous, serverStates: nextWork.serverStates }
          : section === "approvals" ? { ...previous, approvals: nextWork.approvals }
            : { ...previous, links: nextWork.links };
    if (!allowEmptyTimeline && section === "timeline" && previous.timeline.length > 0 && consolidated.timeline.length === 0) {
      const message = "Timelineが空になる保存を安全のため中止しました。一覧を更新して内容を確認してください。";
      setError(message);
      return message;
    }
    const stamped: ReleaseWork = {
      ...consolidated,
      release: section === "release" ? { ...consolidated.release, updatedAt: new Date().toLocaleString("ja-JP") } : consolidated.release,
    };
    selectedRef.current = stamped;
    setSelected(stamped);
    if (demoMode) {
      setDemoWorks((current) => current.map((work) => work.release.id === stamped.release.id ? stamped : work));
      setSummaries((current) => current.map((summary) => summary.id === stamped.release.id ? toSummary(stamped) : summary));
      setError("");
      renewEditing(stamped.release.id);
      return null;
    }
    const saveId = ++latestSaveIdRef.current;
    pendingSaveCountRef.current += 1;
    setSaving(true);
    const save = saveQueueRef.current.then(async () => {
      try {
        const saved = normalizeWork(await saveReleaseWork(stamped, section));
        renewEditing(stamped.release.id);
        if (saveId === latestSaveIdRef.current && selectedRef.current?.release.id === saved.release.id) {
          selectedRef.current = saved;
          setSelected(saved);
          setSummaries((current) => current.map((summary) => summary.id === saved.release.id ? toSummary(saved) : summary));
          setError("");
        }
        return null;
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : "保存に失敗しました";
        if (saveId === latestSaveIdRef.current && selectedRef.current?.release.id === stamped.release.id) {
          try {
            const reloaded = normalizeWork(await fetchReleaseWork(stamped.release.id));
            selectedRef.current = reloaded;
            setSelected(reloaded);
            setSummaries((current) => current.map((summary) => summary.id === reloaded.release.id ? toSummary(reloaded) : summary));
          } catch {
            selectedRef.current = previous;
            setSelected(previous);
          }
          setError(message);
        }
        return message;
      } finally {
        pendingSaveCountRef.current -= 1;
        if (pendingSaveCountRef.current === 0) setSaving(false);
      }
    });
    saveQueueRef.current = save.then(() => undefined);
    return save;
  }

  async function deleteSelectedWork() {
    if (!selected || !canWrite(selected.release.id)) return;
    const id = selected.release.id;
    if (demoMode) {
      setDemoWorks((current) => current.filter((work) => work.release.id !== id));
      setSummaries((current) => current.filter((summary) => summary.id !== id));
      showList("replace");
      setDeleteConfirmOpen(false);
      setError("");
      return;
    }
    setSaving(true);
    try {
      await deleteReleaseWork(id);
      setSummaries((current) => current.filter((summary) => summary.id !== id));
      showList("replace");
      setDeleteConfirmOpen(false);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "作業を削除できませんでした");
    } finally {
      setSaving(false);
    }
  }

  function openModal(type: ModalType) {
    if ((selectedRef.current || type !== "work") && !canWrite()) return;
    setFormError("");
    setEditTarget(null);
    setModal(type);
  }

  function openEditor(target: EditTarget) {
    if (!canWrite()) return;
    setFormError("");
    setPreview(null);
    setEditTarget(target);
    setModal(target.type);
  }

  function closeModal() {
    setFormError("");
    setModal(null);
    setEditTarget(null);
  }

  const moveTimelineGroup: GroupMove = (id, target) => {
    const current = selectedRef.current;
    if (!current || id === target.id || pendingSaveCountRef.current > 0) return;
    const groups = current.timelineGroups ?? [];
    const moved = groups.find((group) => group.id === id);
    if (!moved) return;
    const timelineGroups = groups.filter((group) => group.id !== id);
    const index = timelineGroups.findIndex((group) => group.id === target.id);
    if (index < 0) return;
    timelineGroups.splice(index + (target.position === "after" ? 1 : 0), 0, moved);
    if (timelineGroups.every((group, offset) => group.id === groups[offset].id)) return;
    void commit({ ...current, timelineGroups }, "timelineGroups");
  };

  const reorderTimeline: TimelineReorder = (sourceId, targetId, targetPlan, position = "before", targetGroupId) => {
    const current = selectedRef.current;
    if (!current) return;
    const sourceIndex = current.timeline.findIndex((item) => item.id === sourceId);
    if (sourceIndex < 0) return;
    const source = current.timeline[sourceIndex];
    if (sourceId === targetId && source.plan === targetPlan) return;
    const timeline = [...current.timeline];
    const [moved] = timeline.splice(sourceIndex, 1);
    const groupId = targetGroupId === undefined ? moved.groupId : targetGroupId ?? undefined;
    if (groupId !== undefined && !current.timelineGroups?.some((group) => group.id === groupId)) return;
    const updated = { ...moved, plan: targetPlan, groupId };
    if (targetId === null) {
      const lastIndex = timeline.reduce((last, item, index) => (
        (targetGroupId === undefined ? item.plan === targetPlan : item.groupId === groupId) ? index : last
      ), -1);
      timeline.splice(lastIndex + 1, 0, updated);
    } else {
      const targetIndex = timeline.findIndex((item) => item.id === targetId);
      if (targetIndex < 0) return;
      timeline.splice(targetIndex + (position === "after" ? 1 : 0), 0, updated);
    }
    if (source.plan === targetPlan && source.groupId === groupId && timeline.every((item, index) => item.id === current.timeline[index].id)) return;
    commit({ ...current, timeline }, "timeline");
  };

  function updateTimelineTime(id: number, startAt: string, endAt: string) {
    const current = selectedRef.current;
    if (!current) return;
    const timeline = current.timeline.map((item) => item.id === id ? { ...item, startAt, endAt } : item);
    commit({ ...current, timeline }, "timeline");
  }

  function updateStaffingTime(id: number, startAt: string, endAt: string) {
    const current = selectedRef.current;
    if (!current) return;
    const staffing = current.staffing.map((item) => item.id === id ? { ...item, startAt, endAt } : item);
    commit({ ...current, staffing }, "staffing");
  }

  function updateServerStateTime(id: number, startAt: string, endAt: string) {
    const current = selectedRef.current;
    const periods = current?.serverStates ?? [];
    const existing = periods.find((period) => period.id === id);
    if (!current || !existing) return;
    const updated = { ...existing, startAt, endAt };
    if (overlapsServerState(periods, updated)) {
      setError("同じコンポーネントのサーバ状態が重なるため、日時を変更できませんでした。");
      return;
    }
    void commit({ ...current, serverStates: periods.map((period) => period.id === id ? updated : period) }, "serverStates");
  }

  function updateTimelineStatus(id: number, action: "start" | "complete") {
    const current = selectedRef.current;
    if (!current) return;
    const now = currentLocalDateTime();
    const timeline = current.timeline.map((item) => {
      if (item.id !== id) return item;
      if (action === "start") return { ...item, status: "進行中" as TimelineStatus, actualStartAt: item.actualStartAt || now, actualEndAt: "" };
      const actualStartAt = item.actualStartAt || fromMinutes(toMinutes(now) - 1);
      const actualEndAt = toMinutes(now) > toMinutes(actualStartAt) ? now : fromMinutes(toMinutes(actualStartAt) + 1);
      return { ...item, status: "完了" as TimelineStatus, actualStartAt, actualEndAt };
    });
    commit({ ...current, timeline }, "timeline");
  }

  function updateApprovalStatus(id: number, status: ApprovalStatus) {
    const current = selectedRef.current;
    if (!current) return;
    const approvals = current.approvals.map((item) => item.id === id ? { ...item, status } : item);
    commit({ ...current, approvals }, "approvals");
  }

  function requestDetailDelete(target: DetailTarget) {
    if (!canWrite()) return;
    setPreview(null);
    closeModal();
    setDetailDeleteTarget(target);
  }

  function connectTimeline(sourceId: number, targetId: number) {
    const current = selectedRef.current;
    const source = current?.timeline.find((item) => item.id === sourceId);
    if (!current || !source || source.successorIds?.includes(targetId)) return;
    if (!current.timeline.some((item) => item.id === targetId) || createsDependencyCycle(current.timeline, sourceId, targetId)) return;
    const timeline = current.timeline.map((item) => item.id === sourceId
      ? { ...item, successorIds: [...(item.successorIds ?? []), targetId] }
      : item);
    commit({ ...current, timeline }, "timeline");
  }

  function deleteDetail() {
    const target = detailDeleteTarget;
    const current = selectedRef.current;
    if (!target || !current || !canWrite(current.release.id)) return;
    setDetailDeleteTarget(null);
    if (target.type === "timeline") {
      const timeline = normalizeDependencies(current.timeline.filter((item) => item.id !== target.item.id));
      commit({ ...current, timeline }, "timeline", true);
    } else if (target.type === "staffing") {
      commit({ ...current, staffing: current.staffing.filter((item) => item.id !== target.item.id) }, "staffing");
    } else if (target.type === "serverState") {
      void commit({ ...current, serverStates: current.serverStates?.filter((item) => item.id !== target.item.id) ?? [] }, "serverStates");
    } else if (target.type === "approval") {
      const timeline = current.timeline.map((item) => item.approvalId === target.item.id ? { ...item, approvalId: undefined } : item);
      commit({ ...current, approvals: current.approvals.filter((item) => item.id !== target.item.id) }, "approvals");
      if (timeline.some((item, index) => item !== current.timeline[index])) {
        const latest = selectedRef.current;
        if (latest) commit({ ...latest, timeline }, "timeline", true);
      }
    } else {
      const timeline = current.timeline.map((item) => item.resourceLinkId === target.item.id ? { ...item, resourceLinkId: undefined } : item);
      commit({ ...current, links: current.links.filter((item) => item.id !== target.item.id) }, "links");
      if (timeline.some((item, index) => item !== current.timeline[index])) {
        const latest = selectedRef.current;
        if (latest) commit({ ...latest, timeline }, "timeline", true);
      }
    }
  }

  async function submitCopy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !canWrite(selected.release.id)) return;
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    const input: CreateReleaseInput = {
      systemId: String(values.systemId),
      name: String(values.name),
      projectNumber: String(values.projectNumber),
      releaseDate: String(values.releaseDate).replace("T", " "),
      environment: String(values.environment),
      manager: String(values.manager),
    };
    const draft = buildReleaseCopy(selected, input);
    if (demoMode) {
      const id = demoWorks.reduce((largest, work) => Math.max(largest, work.release.id), 0) + 1;
      const created = { ...draft, release: { ...draft.release, id, updatedBy: "GitHub Pages Demo" } };
      setDemoWorks((current) => [created, ...current]);
      setSummaries((current) => [toSummary(created), ...current]);
      leaveEditMode();
      setSelected(created);
      setCopyOpen(false);
      updateReleaseUrl(id, "push");
      setError("");
      window.scrollTo({ top: 0 });
      return;
    }
    setSaving(true);
    try {
      const created = normalizeWork(await createReleaseCopy(draft));
      setSummaries((current) => [toSummary(created), ...current]);
      leaveEditMode();
      setSelected(created);
      setCopyOpen(false);
      updateReleaseUrl(created.release.id, "push");
      setError("");
      window.scrollTo({ top: 0 });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "作業をコピーできませんでした");
    } finally {
      setSaving(false);
    }
  }

  async function submitItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!modal) return;
    if ((modal !== "work" || editTarget?.type === "work") && !canWrite()) return;
    const formData = new FormData(event.currentTarget);
    const values = Object.fromEntries(formData.entries());

    if (modal === "work") {
      if (editTarget?.type === "work" && selected) {
        const nextWork: ReleaseWork = {
          ...selected,
          release: {
            ...selected.release,
            systemId: String(values.systemId),
            name: String(values.name),
            projectNumber: String(values.projectNumber),
            releaseDate: String(values.releaseDate).replace("T", " "),
            environment: String(values.environment),
            manager: String(values.manager),
            status: String(values.status),
          },
        };
        closeModal();
        commit(nextWork, "release");
        return;
      }
      const input: CreateReleaseInput = {
        systemId: String(values.systemId),
        name: String(values.name),
        projectNumber: String(values.projectNumber),
        releaseDate: String(values.releaseDate).replace("T", " "),
        environment: String(values.environment),
        manager: String(values.manager),
      };
      if (demoMode) {
        const id = demoWorks.reduce((largest, work) => Math.max(largest, work.release.id), 0) + 1;
        const created: ReleaseWork = { release: { id, ...input, status: "準備中", updatedBy: "GitHub Pages Demo", updatedAt: new Date().toLocaleString("ja-JP") }, timeline: [], staffing: [], approvals: [], links: [] };
        setDemoWorks((current) => [created, ...current]);
        setSummaries((current) => [toSummary(created), ...current]);
        setSelected(created);
        updateReleaseUrl(id, "push");
        closeModal();
        setError("");
        return;
      }
      setSaving(true);
      try {
        const created = await createReleaseWork(input);
        setSummaries((current) => [toSummary(created), ...current]);
        setSelected(created);
        updateReleaseUrl(created.release.id, "push");
        closeModal();
        setError("");
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "作業を登録できませんでした");
      } finally {
        setSaving(false);
      }
      return;
    }

    if (!selected) return;
    if (modal === "timelineGroup") {
      const current = selectedRef.current;
      if (!current || pendingSaveCountRef.current > 0) return;
      const name = String(values.groupName ?? "").trim();
      const groups = current.timelineGroups ?? [];
      const editingId = editTarget?.type === "timelineGroup" ? editTarget.item.id : undefined;
      if (editingId !== undefined && !groups.some((group) => group.id === editingId)) {
        setFormError("対象の作業グループが見つかりません。画面を更新してください。");
        return;
      }
      if (!name || groups.some((group) => group.id !== editingId && group.name === name)) {
        setFormError(name ? "同じ名前のグループが存在します。" : "グループ名を入力してください。");
        return;
      }
      const group = { id: editingId ?? nextId(groups), name };
      const timelineGroups = editingId === undefined ? [...groups, group] : groups.map((item) => item.id === editingId ? group : item);
      setFormError("");
      const error = await commit({ ...current, timelineGroups }, "timelineGroups");
      if (error) {
        setFormError(error);
        return;
      }
      setAddedGroup({ releaseId: current.release.id, groupId: group.id });
      closeModal();
      return;
    }
    if (modal === "timeline") {
      values.startAt = `${String(values.workDate)}T${String(values.startTime)}`;
      values.endAt = `${String(values.endDate)}T${String(values.endTime)}`;
    }
    if ((modal === "staffing" || modal === "timeline" || modal === "serverState") && String(values.endAt) <= String(values.startAt)) {
      setFormError("終了日時は開始日時より後にしてください。入力内容を確認してください。");
      return;
    }
    if (modal === "timeline" && values.actualEndAt && !values.actualStartAt) {
      setFormError("実績終了日時を入力する場合は、実績開始日時も入力してください。");
      return;
    }
    if (modal === "timeline" && values.actualStartAt && values.actualEndAt && String(values.actualEndAt) <= String(values.actualStartAt)) {
      setFormError("実績終了日時は実績開始日時より後にしてください。");
      return;
    }
    if (modal === "serverState") {
      const current = selectedRef.current;
      if (!current || pendingSaveCountRef.current > 0) return;
      const periods = current.serverStates ?? [];
      const editing = editTarget?.type === "serverState" ? editTarget.item : null;
      const item: ServerStatePeriod = {
        id: editing?.id ?? nextId(periods),
        component: String(values.stateComponent ?? "").trim(),
        status: String(values.serverStatus ?? "").trim(),
        startAt: String(values.startAt), endAt: String(values.endAt),
      };
      if (!item.component || !item.status) {
        setFormError("対象コンポーネントと状態を入力してください。");
        return;
      }
      if (overlapsServerState(periods, item)) {
        setFormError("同じコンポーネントの状態は時間帯を重ねずに登録してください。");
        return;
      }
      const serverStates = editing ? periods.map((period) => period.id === item.id ? item : period) : [...periods, item];
      setFormError("");
      const error = await commit({ ...current, serverStates }, "serverStates");
      if (error) setFormError(error);
      else closeModal();
      return;
    }
    let nextWork = selected;
    if (modal === "staffing") {
      const editing = editTarget?.type === "staffing" ? editTarget.item : null;
      const workMode = normalizeStaffingMode(String(values.workMode || ""), String(values.location || ""));
      const item: StaffingAssignment = { id: editing?.id ?? nextId(selected.staffing), name: String(values.name), phone: String(values.phone || ""), startAt: String(values.startAt), endAt: String(values.endAt), workMode, location: String(values.location || workMode), note: String(values.note || "") };
      nextWork = { ...selected, staffing: editing ? selected.staffing.map((row) => row.id === editing.id ? item : row) : [...selected.staffing, item] };
    } else if (modal === "timeline") {
      const editing = editTarget?.type === "timeline" ? editTarget.item : null;
      const kind = String(values.kind || "作業") as TimelineKind;
      const approvalId = Number(values.approvalId);
      const resourceLinkId = Number(values.resourceLinkId);
      const id = editing?.id ?? nextId(selected.timeline);
      const predecessorIds = formData.getAll("predecessorIds").map(Number);
      const successorIds = formData.getAll("successorIds").map(Number);
      const item: TimelineItem = { id, successorIds, component: String(values.component ?? "").trim(), groupId: selected.timelineGroups?.find((group) => group.id === Number(values.groupId))?.id, startAt: String(values.startAt), endAt: String(values.endAt), actualStartAt: String(values.actualStartAt || ""), actualEndAt: String(values.actualEndAt || ""), title: String(values.title), content: String(values.content || ""), owner: String(values.owner), status: String(values.status || "未着手") as TimelineStatus, plan: String(values.plan || "本線") as TimelinePlan, kind, approvalId: kind === "申請物" && Number.isInteger(approvalId) && approvalId > 0 ? approvalId : undefined, resourceLinkId: kind === "作業" && Number.isInteger(resourceLinkId) && resourceLinkId > 0 ? resourceLinkId : undefined };
      const updatedTimeline = editing ? selected.timeline.map((row) => row.id === editing.id ? item : row) : [...selected.timeline, item];
      const timeline = setTimelineDependencies(updatedTimeline, id, predecessorIds, successorIds);
      if (!timeline) {
        setFormError("循環する依存関係は設定できません。前提作業または後続作業を見直してください。");
        return;
      }
      nextWork = { ...selected, timeline };
    } else if (modal === "approval") {
      const editing = editTarget?.type === "approval" ? editTarget.item : null;
      const item: ApprovalItem = { id: editing?.id ?? nextId(selected.approvals), title: String(values.title), category: String(values.category || ""), owner: String(values.owner), due: String(values.due), status: String(values.status || "未申請") as ApprovalItem["status"], url: String(values.url), note: String(values.note || "") };
      nextWork = { ...selected, approvals: editing ? selected.approvals.map((row) => row.id === editing.id ? item : row) : [...selected.approvals, item] };
    } else {
      const editing = editTarget?.type === "link" ? editTarget.item : null;
      const item: ResourceLink = { id: editing?.id ?? nextId(selected.links), title: String(values.title), category: String(values.category), description: String(values.description), url: String(values.url), note: String(values.note || "") };
      nextWork = { ...selected, links: editing ? selected.links.map((row) => row.id === editing.id ? item : row) : [...selected.links, item] };
    }
    closeModal();
    commit(nextWork, modal === "staffing" ? "staffing" : modal === "timeline" ? "timeline" : modal === "approval" ? "approvals" : "links");
  }

  return (
    <main className="app-shell">
      {showSplash && <div className="splash-screen" role="status" aria-label="Release Hubを起動しています"><img src={`${import.meta.env.BASE_URL}release-hub-splash.png`} alt="Release Hub リリース情報を、ひとつに。" /></div>}
      <Sidebar detailOpen={Boolean(selected)} adminOpen={adminOpen} onShowList={() => showList()} onShowAdmin={() => showApprovalCategoryAdmin()} />
      <section className="content">
        {error && <div className="error-banner">{error} — API起動前はサンプルデータを表示します</div>}
        {adminOpen ? (
          <ApprovalCategoryAdmin categories={approvalCategories} saving={categorySaving} error={categoryError} onBack={() => showList()} onCreate={addApprovalCategory} onSave={updateApprovalCategory} onDelete={removeApprovalCategory} />
        ) : selected ? (
          <WorkDetail editable={editable} startingEdit={startingEdit} editNotice={editNotice} editSession={editSession} onBeginEditing={() => void beginEditing()} onEndEditing={() => leaveEditMode()} work={selected} loading={loading} saving={saving} onBack={() => showList()} onRefresh={() => void openWork(selected.release.id, "none")} onCopy={() => setCopyOpen(true)} onDelete={() => setDeleteConfirmOpen(true)} onOpenModal={openModal} onOpenEditor={openEditor} onOpenPreview={setPreview} onMoveGroup={moveTimelineGroup} onConnectTimeline={connectTimeline} onReorderTimeline={reorderTimeline} onUpdateTimelineTime={updateTimelineTime} onUpdateServerStateTime={updateServerStateTime} onUpdateStaffingTime={updateStaffingTime} onUpdateTimelineStatus={updateTimelineStatus} onUpdateApprovalStatus={updateApprovalStatus} />
        ) : (
          <WorkList summaries={summaries} loading={loading} onCreate={() => openModal("work")} onRefresh={() => void loadSummaries()} onOpen={openWork} />
        )}
      </section>
      {modal && <ItemModal serverStates={selected?.serverStates ?? []} timelineGroups={selected?.timelineGroups ?? []} timelineItems={selected?.timeline ?? []} type={modal} editTarget={editTarget} releaseDate={selected?.release.releaseDate} staffing={selected?.staffing || []} approvals={selected?.approvals || []} links={selected?.links || []} approvalCategories={approvalCategories} formError={formError} saving={saving} onClose={() => { if ((modal !== "timelineGroup" && modal !== "serverState") || pendingSaveCountRef.current === 0) closeModal(); }} onSubmit={submitItem} onRequestDelete={requestDetailDelete} />}
      {preview && <PreviewModal editable={editable && !saving} timelineItems={selected?.timeline ?? []} preview={preview} onClose={() => setPreview(null)} onEdit={(target) => openEditor(target)} onRequestDelete={requestDetailDelete} />}
      {copyOpen && selected && <CopyWorkModal work={selected} saving={saving} onClose={() => setCopyOpen(false)} onSubmit={submitCopy} />}
      {deleteConfirmOpen && selected && <DeleteConfirmModal work={selected} saving={saving} onClose={() => setDeleteConfirmOpen(false)} onConfirm={() => void deleteSelectedWork()} />}
      {detailDeleteTarget && <DetailDeleteConfirmModal target={detailDeleteTarget} saving={saving} onClose={() => setDetailDeleteTarget(null)} onConfirm={deleteDetail} />}
    </main>
  );
}

function Sidebar({ detailOpen, adminOpen, onShowList, onShowAdmin }: { detailOpen: boolean; adminOpen: boolean; onShowList: () => void; onShowAdmin: () => void }) {
  return <aside className="sidebar">
    <div className="brand"><span className="brand-mark">R</span><span>Release Hub</span></div>
    <nav aria-label="メインメニュー">
      {!detailOpen && !adminOpen ? <span className="nav-item nav-current active"><span>▦</span>作業一覧</span> : <button className="nav-item nav-back" onClick={onShowList}><span>‹</span>作業一覧へ戻る</button>}{detailOpen && <><span className="nav-group-label">この作業</span><div className="nav-children"><a className="nav-item" href="#overview"><span>⌂</span>作業概要</a><a className="nav-item" href="#timeline"><span>◷</span>タイムチャート</a><a className="nav-item" href="#approvals"><span>✓</span>申請物</a><a className="nav-item" href="#links"><span>↗</span>リンク集</a></div></>}<span className="nav-group-label">管理</span><button className={`nav-item ${adminOpen ? "active" : ""}`} onClick={onShowAdmin}><span>⚙</span>申請種別管理</button>
    </nav>
    <div className="side-note"><strong>親子構造で管理</strong><span>作業を登録し、必要な明細をひとつに集約</span></div>
    <div className="user-chip"><span className="avatar">RT</span><div><strong>Release Team</strong><small>社内環境</small></div></div>
  </aside>;
}

function ApprovalCategoryAdmin({ categories, saving, error, onBack, onCreate, onSave, onDelete }: { categories: Category[]; saving: boolean; error: string; onBack: () => void; onCreate: (name: string, description: string) => Promise<boolean>; onSave: (category: Category) => Promise<boolean>; onDelete: (id: number) => Promise<boolean> }) {
  const [editingId, setEditingId] = useState<number | null>(null);
  const [deleteId, setDeleteId] = useState<number | null>(null);

  async function submitNew(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form).entries());
    if (await onCreate(String(values.name), String(values.description || ""))) form.reset();
  }

  async function submitEdit(event: FormEvent<HTMLFormElement>, category: Category) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    if (await onSave({ ...category, name: String(values.name), description: String(values.description || "") })) setEditingId(null);
  }

  async function confirmDelete(id: number) {
    if (await onDelete(id)) setDeleteId(null);
  }

  return <>
    <header className="topbar admin-topbar"><div><button className="back-button" onClick={onBack}>‹ 作業一覧</button><span className="eyebrow">ADMINISTRATION</span><h1>申請種別管理</h1><p>申請物で利用するカテゴリ候補を管理します。認証・権限制御なしで利用できます。</p></div></header>
    <section className="admin-overview"><div><span className="section-kicker">APPROVAL CATEGORY MASTER</span><strong>{categories.length}</strong><p>登録済みの申請種別</p></div><div><strong>自由入力対応</strong><p>申請登録時はマスタ選択のほか、任意の種別名も入力できます。</p></div></section>
    {error && <div className="admin-error" role="alert">{error}</div>}
    <div className="admin-grid">
      <section className="panel category-create-panel"><div className="panel-heading"><div><span className="section-kicker">NEW CATEGORY</span><h2>申請種別を追加</h2></div></div><form onSubmit={submitNew}><label>申請種別名<input name="name" placeholder="例：資源配布、WF" required autoFocus /></label><label>説明（任意）<textarea name="description" rows={4} placeholder="利用目的や対象となる申請を記載" /></label><button type="submit" className="primary-button" disabled={saving}>{saving ? "保存中" : "＋ 申請種別を追加"}</button></form></section>
      <section className="panel category-list-panel"><div className="panel-heading"><div><span className="section-kicker">CATEGORIES</span><h2>登録済み申請種別</h2></div><span className="list-count">{categories.length}件</span></div><div className="category-list">
        {categories.map((category) => editingId === category.id ? <form className="category-edit-row" key={category.id} onSubmit={(event) => void submitEdit(event, category)}><label>申請種別名<input name="name" defaultValue={category.name} required autoFocus /></label><label>説明（任意）<textarea name="description" defaultValue={category.description} rows={3} /></label><div><button type="button" className="ghost-button" onClick={() => setEditingId(null)} disabled={saving}>キャンセル</button><button type="submit" className="primary-button" disabled={saving}>{saving ? "保存中" : "変更を保存"}</button></div></form> : <article className="category-row" key={category.id}><span className="category-icon">✓</span><div><strong>{category.name}</strong><p>{category.description || "説明未設定"}</p></div>{deleteId === category.id ? <div className="category-delete-confirm"><span>削除しますか？</span><button type="button" onClick={() => setDeleteId(null)} disabled={saving}>戻る</button><button type="button" className="danger" onClick={() => void confirmDelete(category.id)} disabled={saving}>削除</button></div> : <div className="category-row-actions"><button type="button" onClick={() => { setEditingId(category.id); setDeleteId(null); }} disabled={saving}>編集</button><button type="button" className="danger" onClick={() => { setDeleteId(category.id); setEditingId(null); }} disabled={saving}>削除</button></div>}</article>)}
        {!categories.length && <div className="empty-state compact"><span>＋</span><h3>申請種別がありません</h3><p>左のフォームから最初の申請種別を登録してください。</p></div>}
      </div></section>
    </div>
  </>;
}

function shiftMonth(month: string, delta: number) {
  const [year, monthNumber] = month.split("-").map(Number);
  return new Date(Date.UTC(year, monthNumber - 1 + delta, 1)).toISOString().slice(0, 7);
}

function buildCalendarDays(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  const first = new Date(Date.UTC(year, monthNumber - 1, 1));
  const gridStart = new Date(first);
  gridStart.setUTCDate(1 - first.getUTCDay());
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(gridStart);
    date.setUTCDate(gridStart.getUTCDate() + index);
    const value = date.toISOString().slice(0, 10);
    return { value, day: date.getUTCDate(), inMonth: value.slice(0, 7) === month };
  });
}

function formatMonth(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  return `${year}年 ${monthNumber}月`;
}

function WorkList({ summaries, loading, onCreate, onRefresh, onOpen }: { summaries: ReleaseSummary[]; loading: boolean; onCreate: () => void; onRefresh: () => void; onOpen: (id: number) => void }) {
  const [view, setView] = useState<"list" | "calendar">("list");
  const [systemFilter, setSystemFilter] = useState(systemFilterFromUrl);
  const [projectFilter, setProjectFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "completed">("all");
  const [groupMode, setGroupMode] = useState<"none" | "projectNumber">("none");
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  useEffect(() => {
    const syncSystemFilter = () => setSystemFilter(systemFilterFromUrl());
    window.addEventListener("popstate", syncSystemFilter);
    return () => window.removeEventListener("popstate", syncSystemFilter);
  }, []);

  function updateSystemFilter(value: string) {
    setSystemFilter(value);
    const url = new URL(window.location.href);
    const query = value.trim();
    if (query) url.searchParams.set("systemid", query);
    else url.searchParams.delete("systemid");
    window.history.replaceState(window.history.state, "", url);
  }
  const systemIds = useMemo(() => [...new Set(summaries.map((item) => item.systemId))].sort((a, b) => a.localeCompare(b, "ja")), [summaries]);
  const projectNumbers = useMemo(() => [...new Set(summaries.map((item) => item.projectNumber).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ja")), [summaries]);
  const identityFiltered = useMemo(() => {
    const systemQuery = systemFilter.trim().toLocaleLowerCase("ja");
    const projectQuery = projectFilter.trim().toLocaleLowerCase("ja");
    return summaries.filter((item) => (!systemQuery || item.systemId.toLocaleLowerCase("ja").includes(systemQuery)) && (!projectQuery || item.projectNumber.toLocaleLowerCase("ja").includes(projectQuery)));
  }, [summaries, systemFilter, projectFilter]);
  const filtered = useMemo(() => identityFiltered.filter((item) => statusFilter === "all" || (statusFilter === "completed" ? item.status === "完了" : item.status !== "完了")), [identityFiltered, statusFilter]);
  const projectGroups = useMemo(() => {
    const groups = new Map<string, ReleaseSummary[]>();
    for (const work of filtered) {
      const key = work.projectNumber || "プロジェクト番号未設定";
      groups.set(key, [...(groups.get(key) || []), work]);
    }
    return [...groups.entries()].sort(([left], [right]) => left === "プロジェクト番号未設定" ? 1 : right === "プロジェクト番号未設定" ? -1 : left.localeCompare(right, "ja"));
  }, [filtered]);
  const activeCount = identityFiltered.filter((item) => item.status !== "完了").length;
  const calendarMonth = selectedMonth ?? (filtered[0]?.releaseDate.slice(0, 7) || summaries[0]?.releaseDate.slice(0, 7) || new Date().toISOString().slice(0, 7));
  const calendarDays = useMemo(() => buildCalendarDays(calendarMonth), [calendarMonth]);
  return <>
    <header className="topbar list-topbar"><div><span className="eyebrow">RELEASE WORKS</span><h1>リリース作業</h1><p>SystemIDごと、または全体の作業予定を一覧・カレンダーで確認できます。</p></div><div className="list-actions"><button className="ghost-button" onClick={onRefresh} disabled={loading}>↻ {loading ? "更新中" : "一覧を更新"}</button><button className="primary-button" onClick={onCreate}>＋ 新しい作業を登録</button></div></header>
    <section className="list-hero">
      <div><span className="section-kicker">OVERVIEW</span><strong>{filtered.length}</strong><p>{systemFilter || projectFilter ? "入力条件に一致するリリース作業" : "全SystemIDのリリース作業"}</p></div>
      <div><span>進行中・準備中</span><strong>{activeCount}</strong></div>
      <div><span>今後の流れ</span><ol><li><i>1</i>作業を登録</li><li><i>2</i>明細を追加</li><li><i>3</i>当日の進捗を更新</li></ol></div>
    </section>
    <section className="panel work-list-panel">
      <div className="panel-heading work-list-heading"><div><span className="section-kicker">{view === "list" ? "RELEASE QUEUE" : "RELEASE CALENDAR"}</span><h2>{view === "list" ? "作業を選択" : "作業カレンダー"}</h2></div><div className="work-view-controls"><label>SystemID<input className="filter-combobox" list="system-filter-options" value={systemFilter} onChange={(event) => updateSystemFilter(event.target.value)} placeholder="すべて／入力して検索" aria-label="SystemIDを入力または候補から絞り込み" /><datalist id="system-filter-options">{systemIds.map((systemId) => <option value={systemId} key={systemId} />)}</datalist></label><label>プロジェクト番号<input className="filter-combobox" list="project-filter-options" value={projectFilter} onChange={(event) => setProjectFilter(event.target.value)} placeholder="すべて／入力して検索" aria-label="プロジェクト番号を入力または候補から絞り込み" /><datalist id="project-filter-options">{projectNumbers.map((projectNumber) => <option value={projectNumber} key={projectNumber} />)}</datalist></label><label>作業状態<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as "all" | "active" | "completed")} aria-label="作業状態で絞り込み"><option value="all">すべて</option><option value="active">未完了</option><option value="completed">完了</option></select></label>{view === "list" && <label>グループ<select value={groupMode} onChange={(event) => setGroupMode(event.target.value as "none" | "projectNumber")} aria-label="作業をグループ化"><option value="none">グループなし</option><option value="projectNumber">プロジェクト番号</option></select></label>}<div className="view-switch" aria-label="作業表示"><button className={view === "list" ? "active" : ""} onClick={() => setView("list")} aria-pressed={view === "list"}>☷ リスト</button><button className={view === "calendar" ? "active" : ""} onClick={() => setView("calendar")} aria-pressed={view === "calendar"}>▦ カレンダー</button></div><span className="list-count">{filtered.length}件</span></div></div>
      {view === "list" ? <><div className="work-table-head"><span>作業名</span><span>SystemID</span><span>作業日時</span><span>責任者</span><span>進捗</span><span>状態</span><span /></div>{!filtered.length ? <div className="empty-state"><span>＋</span><h3>{summaries.length ? "該当する作業はありません" : "最初の作業を登録しましょう"}</h3><p>{summaries.length ? "SystemID、プロジェクト番号または作業状態の絞り込み条件を変更してください。" : "登録後にタイムチャートや申請物を追加できます。"}</p>{!summaries.length && <button className="primary-button" onClick={onCreate}>作業を登録</button>}</div> : groupMode === "projectNumber" ? <div className="project-groups">{projectGroups.map(([projectNumber, works]) => <section className="project-group" key={projectNumber}><div className="project-group-heading"><span>PROJECT</span><strong>{projectNumber}</strong><small>{works.length}件</small></div><div className="work-list"><WorkRows works={works} loading={loading} onOpen={onOpen} /></div></section>)}</div> : <div className="work-list"><WorkRows works={filtered} loading={loading} onOpen={onOpen} /></div>}</> : <div className="release-calendar"><div className="calendar-toolbar"><button type="button" onClick={() => setSelectedMonth((month) => shiftMonth(month ?? calendarMonth, -1))} aria-label="前の月">‹</button><strong>{formatMonth(calendarMonth)}</strong><button type="button" onClick={() => setSelectedMonth((month) => shiftMonth(month ?? calendarMonth, 1))} aria-label="次の月">›</button></div><div className="calendar-weekdays">{["日", "月", "火", "水", "木", "金", "土"].map((day) => <span key={day}>{day}</span>)}</div><div className="calendar-grid">{calendarDays.map((day) => { const works = filtered.filter((work) => work.releaseDate.slice(0, 10) === day.value); return <div className={`calendar-day ${day.inMonth ? "" : "outside"}`} key={day.value}><span className="calendar-day-number">{day.day}</span><div className="calendar-events">{works.map((work) => <button type="button" key={work.id} onClick={() => onOpen(work.id)} disabled={loading} aria-label={`${work.name}の詳細を開く`}><span>{work.releaseDate.slice(11, 16)}</span><strong>{work.name}</strong><small>{work.systemId}{work.projectNumber ? `・${work.projectNumber}` : ""}</small></button>)}</div></div>; })}</div></div>}
    </section>
  </>;
}

function WorkRows({ works, loading, onOpen }: { works: ReleaseSummary[]; loading: boolean; onOpen: (id: number) => void }) {
  return <>{works.map((work) => <button className="work-row" key={work.id} onClick={() => onOpen(work.id)} disabled={loading}>
    <span className="work-title"><i>{work.name.slice(0, 1)}</i><span><strong>{work.name}</strong><small>{work.projectNumber ? `${work.projectNumber}・` : ""}{work.environment}</small></span></span><span className="system-id-badge">{work.systemId}</span>
    <span className="work-date">{work.releaseDate}</span><span>{work.manager}</span><span className="row-progress"><span><i style={{ width: `${work.progress}%` }} /></span><b>{work.progress}%</b><small>{work.timelineCount}工程</small></span><span><em className={`release-status release-status-${work.status}`}>{work.status}</em></span><span className="row-arrow">›</span>
  </button>)}</>;
}

function WorkDetail({ work, editable, startingEdit, editNotice, editSession, onBeginEditing, onEndEditing, loading, saving, onBack, onRefresh, onCopy, onDelete, onOpenModal, onOpenEditor, onOpenPreview, onMoveGroup, onConnectTimeline, onReorderTimeline, onUpdateTimelineTime, onUpdateStaffingTime, onUpdateServerStateTime, onUpdateTimelineStatus, onUpdateApprovalStatus }: { work: ReleaseWork; editable: boolean; startingEdit: boolean; editNotice: string; editSession: EditSession | null; onBeginEditing: () => void; onEndEditing: () => void; loading: boolean; saving: boolean; onBack: () => void; onRefresh: () => void; onCopy: () => void; onDelete: () => void; onOpenModal: (type: ModalType) => void; onOpenEditor: (target: EditTarget) => void; onOpenPreview: (preview: PreviewItem) => void; onMoveGroup: GroupMove; onConnectTimeline: (sourceId: number, targetId: number) => void; onReorderTimeline: TimelineReorder; onUpdateTimelineTime: (id: number, startAt: string, endAt: string) => void; onUpdateServerStateTime: (id: number, startAt: string, endAt: string) => void; onUpdateStaffingTime: (id: number, startAt: string, endAt: string) => void; onUpdateTimelineStatus: (id: number, action: "start" | "complete") => void; onUpdateApprovalStatus: (id: number, status: ApprovalStatus) => void }) {
  const [timelineView, setTimelineView] = useState<"list" | "gantt">("gantt");
  const [shareState, setShareState] = useState<"idle" | "copied" | "failed">("idle");
  const editDisabled = !editable || loading || saving || startingEdit;
  function openDetail(item: PreviewItem) {
    if (editDisabled) onOpenPreview(item);
    else onOpenEditor(item);
  }
  const progress = useMemo(() => work.timeline.length ? Math.round((work.timeline.filter((item) => item.status === "完了").length / work.timeline.length) * 100) : 0, [work.timeline]);
  const completed = work.timeline.filter((item) => item.status === "完了").length;
  const approved = work.approvals.filter((item) => item.status === "結了済").length;
  async function copyShareUrl() {
    const url = new URL(window.location.href);
    url.searchParams.set("release", String(work.release.id));
    try {
      await navigator.clipboard.writeText(url.toString());
      setShareState("copied");
      window.setTimeout(() => setShareState("idle"), 2_000);
    } catch {
      setShareState("failed");
    }
  }
  return <>
    <header className="release-detail-header">
      <div className="topbar">
        <div>
          <button className="back-button" onClick={onBack}>‹ 作業一覧</button>
          <span className="eyebrow">RELEASE CONTROL CENTER</span>
          <h1>{work.release.name}</h1>
        </div>
        <div className="top-actions">
          <button className="ghost-button" onClick={onRefresh} disabled={loading || saving || startingEdit}>↻ {loading ? "更新中" : "更新"}</button>
          <button className="ghost-button" onClick={() => void copyShareUrl()}>↗ {shareState === "copied" ? "URLをコピーしました" : shareState === "failed" ? "コピーできませんでした" : "共有URLをコピー"}</button>
          <button className="ghost-button" onClick={() => downloadReleaseCsv(work)} disabled={loading || saving}>CSV出力</button>
          <button className="ghost-button" onClick={onCopy} disabled={editDisabled}>⧉ 作業をコピー</button>
          <button className="danger-button" onClick={onDelete} disabled={editDisabled}>作業を削除</button>
          <button className="ghost-button" disabled={editDisabled} onClick={() => onOpenEditor({ type: "work", item: work.release })}>作業情報を編集</button>
        </div>
      </div>
      <div className={`release-edit-banner ${editable ? "editing" : ""}`}>
        <div className="release-edit-banner-copy" role="status">
          <strong>{editable ? (saving ? "編集中・保存中" : "編集中") : "読み取り専用で表示中"}</strong>
          <p>{editNotice || (editable && editSession
            ? `編集期限 ${new Date(editSession.expiresAt).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })}。保存すると30分延長されます。`
            : "変更するには「更新して編集」を押してください。最新のデータを取得してから編集できます。")}</p>
        </div>
        <button className={editable ? "ghost-button" : "primary-button"} disabled={loading || saving || startingEdit}
          onClick={editable ? onEndEditing : onBeginEditing}>
          {startingEdit ? "最新データを取得中" : editable ? "編集を終了" : "更新して編集"}
        </button>
      </div>
    </header>
    <div id="overview" className="release-banner"><div className="release-main"><span className="status-pill">{work.release.status}</span><h2>{work.release.projectNumber || "プロジェクト番号未設定"}</h2><p><span className="system-id-badge">{work.release.systemId}</span>{work.release.environment} 環境</p></div><div className="release-meta"><div><span>実施日時</span><strong>{work.release.releaseDate}</strong></div><div><span>責任者</span><strong>{work.release.manager}</strong></div><div><span>作業進捗</span><strong>{progress}%</strong></div><div className="progress-track"><i style={{ width: `${progress}%` }} /></div></div></div>
    <div className="summary-grid"><article className="metric-card"><span className="metric-icon blue">◷</span><div><small>作業項目</small><strong>{work.timeline.length}</strong><em>件</em></div><p>{completed}件 完了</p></article><article className="metric-card"><span className="metric-icon purple">♙</span><div><small>当日体制</small><strong>{work.staffing.length}</strong><em>名</em></div><p>対応メンバー</p></article><article className="metric-card"><span className="metric-icon green">✓</span><div><small>申請・承認</small><strong>{approved}</strong><em>/{work.approvals.length}</em></div><p>結了済み</p></article><article className="metric-card"><span className="metric-icon amber">↗</span><div><small>関連資料</small><strong>{work.links.length}</strong><em>件</em></div><p>すぐにアクセス</p></article></div>
    <div className="workspace-grid"><section id="timeline" className={`panel timeline-panel ${timelineView === "gantt" ? "gantt-panel" : ""}`}><div className="panel-heading"><div><span className="section-kicker">ALL-IN-ONE</span><h2>タイムチャート</h2><p className="timeline-drag-hint">{!editable || timelineView === "list" ? "作業・サーバ状態・当日体制を確認" : "作業名の左の⋮⋮で並べ替え・グループ移動。各バーは5分単位でドラッグ変更。バー左下の丸で前提、右下の丸で後続を接続"}</p></div><div className="panel-actions"><div className="view-switch" aria-label="オールインワン表示"><button className={timelineView === "list" ? "active" : ""} onClick={() => setTimelineView("list")} aria-pressed={timelineView === "list"}>☷ リスト</button><button className={timelineView === "gantt" ? "active" : ""} onClick={() => setTimelineView("gantt")} aria-pressed={timelineView === "gantt"}>▥ ガント</button></div><button className="ghost-button compact-button" disabled={editDisabled} onClick={() => onOpenModal("timelineGroup")}>＋ グループ</button><button className="ghost-button compact-button" disabled={editDisabled} onClick={() => onOpenModal("serverState")}>＋ サーバ状態</button><button className="staffing-button compact-button" disabled={editDisabled} onClick={() => onOpenModal("staffing")}>＋ 体制</button><button className="primary-button compact-button" disabled={editDisabled} onClick={() => onOpenModal("timeline")}>＋ 作業</button></div></div>{timelineView === "list" ? <AllInOneList editable={editable} serverStates={work.serverStates ?? []} onEditServerState={(item) => openDetail({ type: "serverState", item })} onMoveGroup={onMoveGroup} onEditGroup={(group) => onOpenEditor({ type: "timelineGroup", item: group })} groups={work.timelineGroups ?? []} items={work.timeline} assignments={work.staffing} approvals={work.approvals} links={work.links} disabled={loading || saving} onEditTimeline={(item) => openDetail({ type: "timeline", item })} onEditStaffing={(item) => openDetail({ type: "staffing", item })} onOpenApproval={(item) => onOpenPreview({ type: "approval", item })} onOpenResource={(item) => onOpenPreview({ type: "link", item })} onReorder={onReorderTimeline} onStatusChange={onUpdateTimelineStatus} /> : <GanttChart editable={editable} serverStates={work.serverStates ?? []} onEditServerState={(item) => openDetail({ type: "serverState", item })} onServerStateTimeChange={onUpdateServerStateTime} onMoveGroup={onMoveGroup} onEditGroup={(group) => onOpenEditor({ type: "timelineGroup", item: group })} groups={work.timelineGroups ?? []} onReorder={onReorderTimeline} onConnect={onConnectTimeline} items={work.timeline} assignments={work.staffing} approvals={work.approvals} links={work.links} disabled={loading || saving} onEdit={(item) => openDetail({ type: "timeline", item })} onEditStaffing={(item) => openDetail({ type: "staffing", item })} onOpenPreview={onOpenPreview} onTimeChange={onUpdateTimelineTime} onStaffingTimeChange={onUpdateStaffingTime} onStatusChange={onUpdateTimelineStatus} />}</section>
      <section id="approvals" className="panel approvals-panel"><div className="panel-heading"><div><span className="section-kicker">APPROVALS</span><h2>申請物一覧</h2></div><button className="ghost-button" disabled={editDisabled} onClick={() => onOpenModal("approval")}>＋ 追加</button></div><div className="approval-list">{work.approvals.map((item) => <article key={item.id} className="approval-row"><button type="button" className="approval-detail-button" onClick={() => onOpenPreview({ type: "approval", item })} aria-label={`${item.title}の詳細を開く`}><span className={`approval-status-icon status-${item.status}`} aria-hidden="true">{item.status === "未申請" ? "○" : item.status === "申請中" ? "↗" : item.status === "回付済" ? "⇢" : "✓"}</span><span><strong>{item.title}</strong><small>{item.category ? <b className="approval-category-badge">{item.category}</b> : null}{item.owner}・期限 {formatDueDate(item.due)}</small>{item.note && <small className="item-note">備考：{item.note}</small>}</span><span className="external-link">詳細 ›</span></button><div className="approval-quick-actions"><select value={item.status} onChange={(event) => onUpdateApprovalStatus(item.id, event.target.value as ApprovalStatus)} disabled={editDisabled} aria-label={`${item.title}のステータス`}><option>未申請</option><option>申請中</option><option>回付済</option><option>結了済</option></select>{item.url ? <a href={item.url} target="_blank" rel="noopener noreferrer">開く ↗</a> : <span>URL未登録</span>}</div></article>)}{!work.approvals.length && <p className="section-empty">まだ申請物はありません</p>}</div></section></div>
    <section id="links" className="panel links-panel"><div className="panel-heading"><div><span className="section-kicker">RESOURCES</span><h2>手順書・関連リンク</h2></div><button className="ghost-button" disabled={editDisabled} onClick={() => onOpenModal("link")}>＋ 追加</button></div><div className="link-grid">{work.links.map((item) => <article key={item.id} className="link-card"><button type="button" className="link-card-detail" onClick={() => onOpenPreview({ type: "link", item })} aria-label={`${item.title}の詳細を開く`}><span className="doc-icon">▤</span><span><small>{item.category}</small><strong>{item.title}</strong><p>{item.description}</p>{item.note && <p className="item-note">備考：{item.note}</p>}</span><b>›</b></button>{item.url ? <a className="link-direct-button" href={item.url} target="_blank" rel="noopener noreferrer">そのまま開く ↗</a> : <span className="link-direct-button disabled">URL未登録</span>}</article>)}</div>{!work.links.length && <p className="section-empty links-empty">まだリンクはありません</p>}</section>
    <footer>最終更新：{work.release.updatedAt || "未更新"} ・ {work.release.updatedBy}</footer>
  </>;
}

type TimelineReorder = (sourceId: number, targetId: number | null, targetPlan: TimelinePlan, position?: "before" | "after", targetGroupId?: number | null) => void;
type GanttInsertion = { id: number | null; position: "before" | "after"; groupId: number | null | undefined };
type GroupDrop = { id: number; position: "before" | "after" };
type GroupMove = (id: number, target: GroupDrop) => void;

function useTimelineGroupMove(groups: TimelineGroup[], disabled: boolean, onMove: GroupMove) {
  const pointer = useRef<number | null>(null);
  const [target, setTarget] = useState<GroupDrop | null>(null);

  function handle(id: number, name: string) {
    if (groups.length < 2) return null;

    function dropAt(event: ReactPointerEvent<HTMLButtonElement>): GroupDrop | null {
      const heading = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-timeline-group-heading]");
      const surface = event.currentTarget.closest("[data-timeline-group-surface]");
      if (!heading || !surface?.contains(heading)) return null;
      const targetId = Number(heading.dataset.timelineGroupHeading);
      if (targetId === id) return null;
      const rect = (heading.querySelector(".gantt-section-label") ?? heading).getBoundingClientRect();
      return { id: targetId, position: event.clientY < rect.top + rect.height / 2 ? "before" : "after" };
    }

    function clear(event: ReactPointerEvent<HTMLButtonElement>) {
      if (pointer.current !== event.pointerId) return;
      pointer.current = null;
      setTarget(null);
    }

    return <button type="button" className="timeline-group-move" disabled={disabled}
      aria-label={`${name}グループを並べ替え`} title="上下にドラッグ、または矢印キーでグループを並べ替え"
      onPointerDown={(event) => {
        if (disabled || event.button !== 0 || pointer.current !== null) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pointer.current = event.pointerId;
      }}
      onPointerMove={(event) => {
        if (pointer.current === event.pointerId) setTarget(dropAt(event));
      }}
      onPointerUp={(event) => {
        if (pointer.current !== event.pointerId) return;
        const drop = dropAt(event);
        clear(event);
        if (!disabled && drop) onMove(id, drop);
      }}
      onPointerCancel={clear}
      onLostPointerCapture={clear}
      onKeyDown={(event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        const up = event.key === "ArrowUp";
        const neighbor = groups[groups.findIndex((group) => group.id === id) + (up ? -1 : 1)];
        if (neighbor) onMove(id, { id: neighbor.id, position: up ? "before" : "after" });
      }}>⋮⋮</button>;
  }

  return { handle, target };
}

function GroupNameEditButton({ id, name, disabled, onEdit }: { id: number; name: string; disabled: boolean; onEdit: (group: TimelineGroup) => void }) {
  return <button type="button" className="timeline-group-edit" disabled={disabled}
    aria-label={`${name}のグループ名を編集`} title="グループ名を編集"
    onClick={() => onEdit({ id, name })}>編集</button>;
}

function linkedApproval(item: TimelineItem, approvals: ApprovalItem[]) {
  return item.kind === "申請物" && item.approvalId ? approvals.find((approval) => approval.id === item.approvalId) : undefined;
}

function linkedResource(item: TimelineItem, links: ResourceLink[]) {
  return (item.kind || "作業") === "作業" && item.resourceLinkId ? links.find((link) => link.id === item.resourceLinkId) : undefined;
}

function TimelineList({ items, editable, groups, onEditGroup, onMoveGroup, approvals, links, disabled, onEdit, onOpenApproval, onOpenResource, onReorder, onStatusChange }: { items: TimelineItem[]; editable: boolean; groups: TimelineGroup[]; onMoveGroup: GroupMove; onEditGroup: (group: TimelineGroup) => void; approvals: ApprovalItem[]; links: ResourceLink[]; disabled: boolean; onEdit: (item: TimelineItem) => void; onOpenApproval: (item: ApprovalItem) => void; onOpenResource: (item: ResourceLink) => void; onReorder: TimelineReorder; onStatusChange: (id: number, action: "start" | "complete") => void }) {
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const groupMove = useTimelineGroupMove(groups, disabled || !editable, onMoveGroup);
  const plans: TimelinePlan[] = ["本線", "コンチプラン"];
  const sections = timelineSections(items, groups);
  const numbers = timelineNumbers(groups.length ? sections : [{
    id: null, name: "", items: plans.flatMap((plan) => items.filter((item) => item.plan === plan)),
  }]);
  const listSections = groups.length
    ? sections.map((section) => ({ key: section.id ?? "ungrouped", name: section.name, plan: undefined, groupId: section.id, planItems: section.items }))
    : plans.map((plan) => ({ key: plan, name: plan, plan, groupId: undefined, planItems: items.filter((item) => item.plan === plan) }));
  if (!items.length && !groups.length) return <p className="section-empty">まだ作業明細はありません</p>;
  return <div className="timeline-list" data-timeline-group-surface>{listSections.map(({ key, name, plan, groupId, planItems }) => {
    return <section className={`timeline-group ${plan ? `plan-${plan}` : ""}`} key={key}
      onDragOver={(event) => { if (draggingId !== null && !disabled) event.preventDefault(); }}
      onDrop={(event) => {
        event.preventDefault();
        const source = items.find((item) => item.id === draggingId);
        if (!disabled && source) onReorder(source.id, null, plan ?? source.plan, "after", groupId);
        setDraggingId(null);
      }}><div className="timeline-group-heading" id={groupId == null ? undefined : `timeline-group-${groupId}`}
        data-timeline-group-heading={groupId ?? undefined}
        data-group-insertion={groupMove.target && groupMove.target.id === groupId ? groupMove.target.position : undefined}
        style={groupId == null ? undefined : { "--timeline-group-hue": timelineGroupHue(name) } as CSSProperties}
        tabIndex={groupId == null ? undefined : -1}>
        {groupId != null && groupMove.handle(groupId, name)}
        <h3>{name}</h3><span>{planItems.length}件</span>
        {groupId != null && <GroupNameEditButton id={groupId} name={name} disabled={disabled || !editable} onEdit={onEditGroup} />}
      </div>
      {planItems.length ? planItems.map((item) => { const approval = linkedApproval(item, approvals); const resource = linkedResource(item, links); return <div key={item.id} draggable={editable && !disabled} className={`timeline-row ${item.status === "完了" ? "done" : ""} ${draggingId === item.id ? "dragging" : ""}`} onClick={() => onEdit(item)} onKeyDown={(event) => { if (event.key === "Enter") onEdit(item); }} onDragStart={(event: DragEvent<HTMLDivElement>) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", String(item.id)); setDraggingId(item.id); }} onDragEnd={() => setDraggingId(null)} onDragOver={(event: DragEvent<HTMLDivElement>) => event.preventDefault()} onDrop={(event: DragEvent<HTMLDivElement>) => { event.preventDefault(); event.stopPropagation(); const sourceId = Number(event.dataTransfer.getData("text/plain")) || draggingId; const source = items.find((row) => row.id === sourceId); if (editable && !disabled && draggingId !== null && source) onReorder(source.id, item.id, plan ?? source.plan, "before", groupId); setDraggingId(null); }} role="button" tabIndex={disabled ? -1 : 0} aria-label={`${item.title}${editable ? "を編集" : "の明細を表示"}`} title={editable ? "ドラッグして並べ替え。クリックで編集" : "クリックで詳細表示"}><span className="drag-handle">⋮⋮</span><span className="time">{formatDateTime(item.startAt)}</span><span className="line"><i>{item.status === "完了" ? "✓" : "•"}</i></span><span className="task"><strong><span className="timeline-item-number">{numbers.get(item.id)}</span><b className={`timeline-kind kind-${item.kind || "作業"}`}>{item.kind || "作業"}</b>{item.title}</strong>{item.component && <small className="timeline-component" title={item.component}>対象：{item.component}</small>}{item.content && <small className="timeline-content">{item.content}</small>}{approval && <button type="button" className="timeline-approval-link" onClick={(event) => { event.stopPropagation(); onOpenApproval(approval); }}>申請物：{approval.title} ›</button>}{resource && <button type="button" className="timeline-resource-link" onClick={(event) => { event.stopPropagation(); onOpenResource(resource); }}>手順書：{resource.title} ›</button>}<small><b className="time-kind planned">予定</b>{groups.length > 0 && `${item.plan}・`}担当：{item.owner}・{formatDateTimeRange(item.startAt, item.endAt)}</small><small className={`actual-time ${item.actualStartAt ? "recorded" : ""}`}><b className="time-kind actual">実績</b>{item.actualStartAt ? item.actualEndAt ? formatDateTimeRange(item.actualStartAt, item.actualEndAt) : `${formatDateTime(item.actualStartAt)}–進行中` : "未入力"}</small></span><span className="timeline-row-actions"><span className={`tag status-${item.status}`}>{item.status}</span>{item.status === "未着手" && <button type="button" className="timeline-action start" disabled={disabled || !editable} onClick={(event) => { event.stopPropagation(); onStatusChange(item.id, "start"); }}>▶ 開始</button>}{item.status === "進行中" && <button type="button" className="timeline-action complete" disabled={disabled || !editable} onClick={(event) => { event.stopPropagation(); onStatusChange(item.id, "complete"); }}>✓ 完了</button>}</span></div>; }) : <p className="timeline-group-empty">ここにドロップして移動</p>}
    </section>;
  })}</div>;
}

function dateTimeParts(value: string) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!match) return { year: 1970, month: 1, day: 1, hours: 0, minutes: 0 };
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]), hours: Number(match[4]), minutes: Number(match[5]) };
}

function toMinutes(value: string) {
  const { year, month, day, hours, minutes } = dateTimeParts(value);
  return Date.UTC(year, month - 1, day, hours, minutes) / 60_000;
}

function formatMinutes(minutes: number) {
  const date = new Date(minutes * 60_000);
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()} ${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")}`;
}

function formatDateTime(value: string) {
  const { month, day, hours, minutes } = dateTimeParts(value);
  return `${month}/${day} ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function formatDueDate(value: string) {
  const match = value.match(/^\d{4}-(\d{2})-(\d{2})$/);
  return match ? `${Number(match[1])}/${Number(match[2])}` : "未設定";
}

function formatDateTimeRange(startAt: string, endAt: string) {
  const start = dateTimeParts(startAt);
  const end = dateTimeParts(endAt);
  const sameDay = start.year === end.year && start.month === end.month && start.day === end.day;
  const endText = sameDay ? `${String(end.hours).padStart(2, "0")}:${String(end.minutes).padStart(2, "0")}` : formatDateTime(endAt);
  return `${formatDateTime(startAt)}–${endText}`;
}

function fromMinutes(minutes: number) {
  return new Date(minutes * 60_000).toISOString().slice(0, 16);
}

function currentLocalMinutes() {
  const now = new Date();
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes()) / 60_000;
}

function currentLocalDateTime() {
  return fromMinutes(currentLocalMinutes());
}

function AllInOneList({ items, editable, groups, onEditGroup, onMoveGroup, assignments, serverStates, onEditServerState, approvals, links, disabled, onEditTimeline, onEditStaffing, onOpenApproval, onOpenResource, onReorder, onStatusChange }: { items: TimelineItem[]; editable: boolean; groups: TimelineGroup[]; onMoveGroup: GroupMove; onEditGroup: (group: TimelineGroup) => void; serverStates: ServerStatePeriod[]; onEditServerState: (item: ServerStatePeriod) => void; assignments: StaffingAssignment[]; approvals: ApprovalItem[]; links: ResourceLink[]; disabled: boolean; onEditTimeline: (item: TimelineItem) => void; onEditStaffing: (item: StaffingAssignment) => void; onOpenApproval: (item: ApprovalItem) => void; onOpenResource: (item: ResourceLink) => void; onReorder: TimelineReorder; onStatusChange: (id: number, action: "start" | "complete") => void }) {
  return <div className="all-in-one-list">
    <section className="operation-list-section"><div className="operation-subheading"><div><span className="operation-icon work">◷</span><h3>タイムチャート</h3></div><span>{items.length}件</span></div><TimelineList editable={editable} onMoveGroup={onMoveGroup} onEditGroup={onEditGroup} groups={groups} items={items} approvals={approvals} links={links} disabled={disabled} onEdit={onEditTimeline} onOpenApproval={onOpenApproval} onOpenResource={onOpenResource} onReorder={onReorder} onStatusChange={onStatusChange} /></section>
    <section className="operation-list-section">
      <div className="operation-subheading"><h3>サーバ状態（予定）</h3><span>{serverStates.length}件</span></div>
      {!serverStates.length ? <p className="section-empty">サーバ状態は未登録です</p> : <div className="server-state-list">{serverStateLanes(serverStates).flatMap(({ periods }) => periods.map((item) =>
        <button type="button" key={item.id} disabled={disabled} onClick={() => onEditServerState(item)}>
          <strong>{item.component}</strong><span>{item.status}</span><small>{formatDateTimeRange(item.startAt, item.endAt)}</small>
        </button>
      ))}</div>}
    </section>
    <section id="staffing" className="operation-list-section"><div className="operation-subheading"><div><span className="operation-icon staffing">♙</span><h3>当日体制</h3></div><span>{assignments.length}名</span></div>
      {!assignments.length ? <p className="section-empty">まだ当日の体制は登録されていません</p> : <div className="staffing-compact-list">{assignments.map((assignment) => <button type="button" className={`staffing-compact-row mode-${assignment.workMode}`} key={assignment.id} onClick={() => onEditStaffing(assignment)} disabled={disabled} aria-label={`${assignment.name}の体制を編集`}><span className="member-avatar">{assignment.name.slice(0, 1)}</span><span className="staffing-person"><span className="staffing-name-line"><strong>{assignment.name}</strong><b className={`staffing-mode-badge mode-${assignment.workMode}`}>{staffingModeIcon(assignment.workMode)} {assignment.workMode}</b></span><small>{assignment.phone || "電話番号未登録"}</small></span><span className="staffing-time"><strong>{formatDateTimeRange(assignment.startAt, assignment.endAt)}</strong><small>{assignment.location || assignment.workMode}{assignment.note ? `・${assignment.note}` : ""}</small></span><span className="row-arrow">›</span></button>)}</div>}
    </section>
  </div>;
}

type GanttDrag = { id: number; itemType: "timeline" | "staffing" | "serverState"; mode: "move" | "start" | "end"; pointerId: number; originX: number; start: number; end: number; currentStart: number; currentEnd: number; laneWidth: number; moved: boolean };

function GanttChart({ items, editable, groups, onEditGroup, onMoveGroup, assignments, serverStates, onEditServerState, onServerStateTimeChange, approvals, links, disabled, onEdit, onEditStaffing, onOpenPreview, onConnect, onReorder, onTimeChange, onStaffingTimeChange, onStatusChange }: { items: TimelineItem[]; editable: boolean; groups: TimelineGroup[]; onMoveGroup: GroupMove; onEditGroup: (group: TimelineGroup) => void; serverStates: ServerStatePeriod[]; onEditServerState: (item: ServerStatePeriod) => void; onServerStateTimeChange: (id: number, startAt: string, endAt: string) => void; assignments: StaffingAssignment[]; approvals: ApprovalItem[]; links: ResourceLink[]; disabled: boolean; onEdit: (item: TimelineItem) => void; onEditStaffing: (item: StaffingAssignment) => void; onOpenPreview: (preview: PreviewItem) => void; onReorder: TimelineReorder; onConnect: (sourceId: number, targetId: number) => void; onTimeChange: (id: number, startAt: string, endAt: string) => void; onStaffingTimeChange: (id: number, startAt: string, endAt: string) => void; onStatusChange: (id: number, action: "start" | "complete") => void }) {
  const chartRef = useRef<HTMLDivElement>(null);
  const groupMove = useTimelineGroupMove(groups, disabled || !editable, onMoveGroup);
  const rowDrag = useRef<{ id: number; pointerId: number } | null>(null);
  const [movingRow, setMovingRow] = useState<number | null>(null);
  const [insertion, setInsertion] = useState<GanttInsertion | null>(null);
  const dragRef = useRef<GanttDrag | null>(null);
  const suppressClickRef = useRef(false);
  const lockedRangeRef = useRef<{ start: number; end: number } | null>(null);
  const [draftTimes, setDraftTimes] = useState<Record<string, { start: number; end: number }>>({});
  const dependencies = useGanttDependencies(chartRef, items, draftTimes, disabled || !editable, onConnect);
  const [currentMinute, setCurrentMinute] = useState(currentLocalMinutes);
  useEffect(() => {
    const timer = window.setInterval(() => setCurrentMinute(currentLocalMinutes()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!items.length && !assignments.length && !groups.length && !serverStates.length) return <p className="section-empty">表示する作業・サーバ状態・当日体制がありません</p>;
  const sections = timelineSections(items, groups);
  const numbers = timelineNumbers(sections);
  const displayRows = sections.flatMap((section) => [
    { section },
    ...section.items.map((item, index) => ({ item, index, siblings: section.items })),
  ]);
  const ranges = items.map((item) => {
    const start = toMinutes(item.startAt);
    const actualStart = item.actualStartAt ? toMinutes(item.actualStartAt) : null;
    const actualEnd = actualStart === null ? null : item.actualEndAt ? toMinutes(item.actualEndAt) : actualStart + 5;
    return { item, start, end: toMinutes(item.endAt), actualStart, actualEnd };
  });
  const staffingRanges = assignments.map((assignment) => ({ assignment, start: toMinutes(assignment.startAt), end: toMinutes(assignment.endAt) }));
  const stateLanes = serverStateLanes(serverStates);
  const rangeById = new Map(ranges.map((range) => [range.item.id, range]));
  const starts = [...ranges.map((range) => range.start), ...ranges.flatMap((range) => range.actualStart === null ? [] : [range.actualStart]), ...staffingRanges.map((range) => range.start), ...serverStates.map((period) => toMinutes(period.startAt))];
  const ends = [...ranges.map((range) => range.end), ...ranges.flatMap((range) => range.actualEnd === null ? [] : [range.actualEnd]), ...staffingRanges.map((range) => range.end), ...serverStates.map((period) => toMinutes(period.endAt))];
  const candidateStart = Math.floor((starts.length ? Math.min(...starts) : currentMinute) / 60) * 60 - 60;
  const candidateEnd = Math.max(candidateStart + 120, Math.ceil(Math.max(...ends) / 60) * 60 + 60);
  const rangeStart = lockedRangeRef.current ? Math.min(lockedRangeRef.current.start, candidateStart) : candidateStart;
  const rangeEnd = lockedRangeRef.current ? Math.max(lockedRangeRef.current.end, candidateEnd) : candidateEnd;
  lockedRangeRef.current = { start: rangeStart, end: rangeEnd };
  const duration = rangeEnd - rangeStart;
  const ticks = Array.from({ length: Math.floor(duration / 60) + 1 }, (_, index) => rangeStart + index * 60);
  const currentTimeVisible = currentMinute >= rangeStart && currentMinute <= rangeEnd;
  const currentTimeLeft = `${((currentMinute - rangeStart) / duration) * 100}%`;

  function rowInsertion(event: ReactPointerEvent<HTMLButtonElement>): GanttInsertion | null {
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-gantt-reorder-row], [data-gantt-group-drop]");
    if (!row || !chartRef.current?.contains(row)) return null;
    if (row.dataset.ganttGroupDrop !== undefined) {
      const groupId = row.dataset.ganttGroupDrop === "" ? null : Number(row.dataset.ganttGroupDrop);
      return { id: null, groupId, position: "after" };
    }
    const id = Number(row.dataset.ganttReorderRow);
    const label = row.querySelector(".gantt-label");
    if (id === rowDrag.current?.id || !label) return null;
    const rect = label.getBoundingClientRect();
    const position = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
    const groupId = rangeById.get(id)?.item.groupId;
    return { id, position, groupId: groups.length ? groupId ?? null : undefined };
  }

  function clearRowDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (rowDrag.current?.pointerId !== event.pointerId) return;
    rowDrag.current = null;
    setMovingRow(null);
    setInsertion(null);
  }

  function draftKey(itemType: GanttDrag["itemType"], id: number) {
    return `${itemType}-${id}`;
  }

  function beginTimeDrag(event: ReactPointerEvent<HTMLElement>, id: number, itemType: GanttDrag["itemType"], mode: GanttDrag["mode"], start: number, end: number) {
    if (disabled || !editable) return;
    const lane = event.currentTarget.closest(".gantt-lane");
    if (!(lane instanceof HTMLElement)) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { id, itemType, mode, pointerId: event.pointerId, originX: event.clientX, start, end, currentStart: start, currentEnd: end, laneWidth: lane.getBoundingClientRect().width, moved: false };
    setDraftTimes((current) => ({ ...current, [draftKey(itemType, id)]: { start, end } }));
  }

  function moveTimeDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const rawDelta = ((event.clientX - drag.originX) / Math.max(1, drag.laneWidth)) * duration;
    const delta = Math.round(rawDelta / 5) * 5;
    let start = drag.start;
    let end = drag.end;
    if (drag.mode === "move") {
      const boundedDelta = Math.max(rangeStart - drag.start, Math.min(rangeEnd - drag.end, delta));
      start += boundedDelta;
      end += boundedDelta;
    } else if (drag.mode === "start") {
      start = Math.max(rangeStart, Math.min(drag.end - 5, drag.start + delta));
    } else {
      end = Math.min(rangeEnd, Math.max(drag.start + 5, drag.end + delta));
    }
    drag.moved ||= start !== drag.start || end !== drag.end;
    drag.currentStart = start;
    drag.currentEnd = end;
    setDraftTimes((current) => ({ ...current, [draftKey(drag.itemType, drag.id)]: { start, end } }));
  }

  function endTimeDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.mode === "move" && drag.moved) suppressClickRef.current = true;
    dragRef.current = null;
    setDraftTimes((current) => {
      const next = { ...current };
      delete next[draftKey(drag.itemType, drag.id)];
      return next;
    });
    if (drag.moved && editable) {
      const saveTime = { timeline: onTimeChange, staffing: onStaffingTimeChange, serverState: onServerStateTimeChange }[drag.itemType];
      saveTime(drag.id, fromMinutes(drag.currentStart), fromMinutes(drag.currentEnd));
    }
  }

  return <div className="gantt-scroll" data-timeline-group-surface><div ref={chartRef} className={`gantt-chart ${currentTimeVisible ? "now-visible" : ""} ${editable ? "" : "readonly"}`} style={{ minWidth: `${Math.max(850, 350 + duration * 1.35)}px`, "--gantt-now-left": currentTimeLeft } as CSSProperties} role="group" aria-label={`${formatMinutes(rangeStart)}から${formatMinutes(rangeEnd)}までの作業と当日体制`}>
    <GanttDependencyLayer {...dependencies.layer} />
    <div className="gantt-corner">作業・メンバー</div><div className="gantt-action-header">操作</div><div className="gantt-axis">{ticks.map((tick) => <span key={tick} style={{ left: `${((tick - rangeStart) / duration) * 100}%` }}>{formatMinutes(tick)}</span>)}{currentTimeVisible ? <i className="gantt-now-marker" style={{ left: currentTimeLeft }}><b>現在 {formatMinutes(currentMinute)}</b></i> : <em className="gantt-now-outside">現在 {formatMinutes(currentMinute)}（表示範囲外）</em>}</div>
    <div className="gantt-section-label"><span className="operation-icon work">◷</span>作業</div><div className="gantt-section-action" aria-hidden="true" /><div className="gantt-section-line"><span>WORK</span><div className="gantt-legend"><i className="planned" />予定<i className="actual" />実績</div></div>
    {displayRows.map((row) => {
      if ("section" in row) {
        if (!groups.length) return null;
        const { section } = row;
        return <div className="gantt-row gantt-group-header" key={`group-${section.id ?? "none"}`}
          data-gantt-group-drop={section.id ?? ""}
          data-timeline-group-heading={section.id ?? undefined}
          data-group-insertion={groupMove.target?.id === section.id ? groupMove.target.position : undefined}
          style={section.id === null ? undefined : { "--timeline-group-hue": timelineGroupHue(section.name) } as CSSProperties}
          data-group-active={insertion?.id === null && insertion.groupId === section.id ? "true" : undefined}>
          <div className="gantt-section-label" id={section.id === null ? undefined : `timeline-group-${section.id}`}
            tabIndex={section.id === null ? undefined : -1} title={section.name}>
            {section.id !== null && groupMove.handle(section.id, section.name)}
            <span>{section.name}</span>
            {section.id !== null && <GroupNameEditButton id={section.id} name={section.name} disabled={disabled || !editable} onEdit={onEditGroup} />}
          </div>
          <div className="gantt-section-action">{section.items.length}件</div>
          <div className="gantt-section-line">{section.items.length === 0 ? "作業行をここにドロップ" : ""}</div>
        </div>;
      }
      const { item, index, siblings } = row;
      const range = rangeById.get(item.id);
      if (!range) return null;
      const { start: savedStart, end: savedEnd, actualStart, actualEnd } = range;
      const draft = draftTimes[draftKey("timeline", item.id)];
      const start = draft?.start ?? savedStart;
      const end = draft?.end ?? savedEnd;
      const dragging = dragRef.current?.itemType === "timeline" && dragRef.current.id === item.id;
      const approval = linkedApproval(item, approvals);
      const resource = linkedResource(item, links);
      const canMove = editable && (items.length > 1 || groups.length > 0);
      return <div className={`gantt-row ${groups.length ? "gantt-group-member" : ""} ${index === siblings.length - 1 ? "gantt-group-last" : ""} ${movingRow === item.id ? "gantt-row-moving" : ""}`} key={item.id}
        data-gantt-reorder-row={item.id} data-insertion={insertion?.id === item.id ? insertion.position : undefined}>
        <div className={`gantt-label ${canMove ? "gantt-label-reorderable" : ""}`}>
          {canMove && <button type="button" className="gantt-row-handle" disabled={disabled}
            aria-label={`${item.title}を並べ替え`} title="上下にドラッグ、または矢印キーで並べ替え"
            onPointerDown={(event) => {
              if (disabled || event.button !== 0 || rowDrag.current) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              rowDrag.current = { id: item.id, pointerId: event.pointerId };
              setMovingRow(item.id);
            }}
            onPointerMove={(event) => {
              if (rowDrag.current?.pointerId === event.pointerId) setInsertion(rowInsertion(event));
            }}
            onPointerUp={(event) => {
              if (rowDrag.current?.pointerId !== event.pointerId) return;
              const target = rowInsertion(event);
              clearRowDrag(event);
              if (!disabled && target) onReorder(item.id, target.id, item.plan, target.position, target.groupId);
            }}
            onPointerCancel={clearRowDrag}
            onLostPointerCapture={clearRowDrag}
            onKeyDown={(event) => {
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              event.preventDefault();
              const up = event.key === "ArrowUp";
              const neighbor = siblings[index + (up ? -1 : 1)];
              if (neighbor) onReorder(item.id, neighbor.id, item.plan, up ? "before" : "after");
            }}
          >⋮⋮</button>}
          <button type="button" className="gantt-label-detail" onClick={() => onOpenPreview({ type: "timeline", item })} disabled={disabled} aria-label={`${item.title}の明細を表示`}>
            <span className="gantt-number-line"><span className="timeline-item-number" title={numbers.get(item.id)}>{numbers.get(item.id)}</span><strong><b className={`timeline-kind kind-${item.kind || "作業"}`}>{item.kind || "作業"}</b>{item.title}</strong></span>
            {item.content && <small className="timeline-content">{item.content}</small>}
            <small><b className="time-kind planned">予定</b>{item.plan}・{item.owner}・{formatDateTimeRange(fromMinutes(start), fromMinutes(end))}</small>
            {item.component && <small className="timeline-component" title={item.component}>対象：{item.component}</small>}
            <small className={item.actualStartAt ? "actual-recorded" : ""}><b className="time-kind actual">実績</b>{item.actualStartAt ? item.actualEndAt ? formatDateTimeRange(item.actualStartAt, item.actualEndAt) : `${formatDateTime(item.actualStartAt)}–進行中` : "未入力"}</small>
          </button>
          {approval && <button type="button" className="timeline-approval-link gantt-approval-link" onClick={() => onOpenPreview({ type: "approval", item: approval })}>申請物：{approval.title} ›</button>}
          {resource && <button type="button" className="timeline-resource-link gantt-resource-link" onClick={() => onOpenPreview({ type: "link", item: resource })}>手順書：{resource.title} ›</button>}
        </div>
        <div className="gantt-action-cell"><span className={`tag status-${item.status}`}>{item.status}</span>{item.status === "未着手" && <button type="button" className="timeline-action start" disabled={disabled || !editable} onClick={() => onStatusChange(item.id, "start")}>▶ 開始</button>}{item.status === "進行中" && <button type="button" className="timeline-action complete" disabled={disabled || !editable} onClick={() => onStatusChange(item.id, "complete")}>✓ 完了</button>}</div>
        <div className="gantt-lane work-gantt-lane" style={{ backgroundSize: `${100 / Math.max(1, ticks.length - 1)}% 100%` }}><div data-dependency-bar={item.id} className={`gantt-bar gantt-${item.status} plan-${item.plan} ${dragging ? "dragging" : ""} ${disabled ? "disabled" : ""}`} style={{ left: `${((start - rangeStart) / duration) * 100}%`, width: `${((end - start) / duration) * 100}%` }}><button className="gantt-bar-content" onPointerDown={(event) => beginTimeDrag(event, item.id, "timeline", "move", savedStart, savedEnd)} onPointerMove={moveTimeDrag} onPointerUp={endTimeDrag} onPointerCancel={endTimeDrag} onClick={() => { if (suppressClickRef.current) { suppressClickRef.current = false; return; } onEdit(item); }} disabled={disabled} aria-label={`${item.title}${editable ? "の予定時間帯をドラッグで移動。クリックで編集" : "の予定を表示"}`} title={editable ? "左右にドラッグして予定時間帯を移動" : "クリックで明細を表示"}><span>{item.status === "完了" ? "✓ " : ""}{item.title}</span></button><button className="gantt-resize-handle start" onPointerDown={(event) => beginTimeDrag(event, item.id, "timeline", "start", savedStart, savedEnd)} onPointerMove={moveTimeDrag} onPointerUp={endTimeDrag} onPointerCancel={endTimeDrag} disabled={disabled} aria-label={`${item.title}の予定開始時刻をドラッグで変更`} title="予定開始時刻を変更" /><button className="gantt-resize-handle end" onPointerDown={(event) => beginTimeDrag(event, item.id, "timeline", "end", savedStart, savedEnd)} onPointerMove={moveTimeDrag} onPointerUp={endTimeDrag} onPointerCancel={endTimeDrag} disabled={disabled} aria-label={`${item.title}の予定終了時刻をドラッグで変更`} title="予定終了時刻を変更" /></div>
          {editable && items.length > 1 && (["predecessor", "successor"] as const).map((direction) => {
            const before = direction === "predecessor";
            const label = before ? "前提作業" : "後続作業";
            return <button key={direction} type="button"
              className={`gantt-dependency-handle ${direction}`}
              style={{ left: `${(((before ? start : end) - rangeStart) / duration) * 100}%` }}
              disabled={disabled}
              aria-label={`${item.title}の${label}を設定`}
              title={`${label}のバーへドラッグ。クリックで編集`}
              {...dependencies.handle(item, direction, onEdit)}
            />;
          })}
          {actualStart !== null && actualEnd !== null && <button type="button" className={`actual-gantt-bar ${item.actualEndAt ? "complete" : "running"}`} style={{ left: `${((actualStart - rangeStart) / duration) * 100}%`, width: `${Math.max(1.2, ((actualEnd - actualStart) / duration) * 100)}%` }} onClick={() => onEdit(item)} disabled={disabled} aria-label={`${item.title}${editable ? "の実績を編集" : "の実績を表示"}`} title={item.actualEndAt ? formatDateTimeRange(item.actualStartAt || "", item.actualEndAt) : `${formatDateTime(item.actualStartAt || "")}から進行中`} />}</div>
      </div>;
    })}
    {stateLanes.length > 0 && <>
      <div className="gantt-section-label">サーバ状態（予定）</div><div className="gantt-section-action" aria-hidden="true" /><div className="gantt-section-line"><span>コンポーネント別</span></div>
      {stateLanes.map(({ component, periods }) => <div className="gantt-row" key={`server-state-${component}`}>
        <div className="gantt-label server-state-label" title={component}><strong>{component}</strong></div>
        <div className="gantt-action-cell" aria-hidden="true" />
        <div className="gantt-lane" style={{ backgroundSize: `${100 / Math.max(1, ticks.length - 1)}% 100%` }}>
          {periods.map((item) => {
            const savedStart = toMinutes(item.startAt);
            const savedEnd = toMinutes(item.endAt);
            const draft = draftTimes[draftKey("serverState", item.id)];
            const start = draft?.start ?? savedStart;
            const end = draft?.end ?? savedEnd;
            const label = `${item.component}・${item.status}`;
            const dragging = dragRef.current?.itemType === "serverState" && dragRef.current.id === item.id;
            const color = item.status.includes("停止") ? "stopped" : item.status.includes("起動") || item.status.includes("稼働") ? "running" : "other";
            const dragEvents = (mode: GanttDrag["mode"]) => ({
              onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => beginTimeDrag(event, item.id, "serverState", mode, savedStart, savedEnd),
              onPointerMove: moveTimeDrag,
              onPointerUp: endTimeDrag,
              onPointerCancel: endTimeDrag,
            });
            return <div key={item.id} className={`staffing-gantt-bar server-state-bar ${color} ${dragging ? "dragging" : ""}`}
              style={{ left: `${((start - rangeStart) / duration) * 100}%`, width: `${((end - start) / duration) * 100}%` }}>
              <button type="button" className="staffing-gantt-content" disabled={disabled}
                aria-label={`${label}の予定を${editable ? "編集" : "表示"}`} title={`${item.status} ${formatDateTimeRange(fromMinutes(start), fromMinutes(end))}`}
                {...dragEvents("move")} onClick={() => {
                  if (suppressClickRef.current) { suppressClickRef.current = false; return; }
                  onEditServerState(item);
                }}><strong>{item.status}</strong><span>{formatDateTimeRange(fromMinutes(start), fromMinutes(end))}</span></button>
              <button type="button" className="gantt-resize-handle start" disabled={disabled} aria-label={`${label}の開始時刻を変更`} {...dragEvents("start")} />
              <button type="button" className="gantt-resize-handle end" disabled={disabled} aria-label={`${label}の終了時刻を変更`} {...dragEvents("end")} />
            </div>;
          })}
        </div>
      </div>)}
    </>}
    <div id="staffing" className="gantt-section-label"><span className="operation-icon staffing">♙</span>当日体制</div><div className="gantt-section-action" aria-hidden="true" /><div className="gantt-section-line staffing"><span>STAFFING</span></div>
    {staffingRanges.map(({ assignment, start: savedStart, end: savedEnd }) => {
      const draft = draftTimes[draftKey("staffing", assignment.id)];
      const start = draft?.start ?? savedStart;
      const end = draft?.end ?? savedEnd;
      const dragging = dragRef.current?.itemType === "staffing" && dragRef.current.id === assignment.id;
      return <div className="gantt-row" key={`staffing-${assignment.id}`}><div className="gantt-label staffing-gantt-label"><button type="button" className="gantt-label-detail staffing-label-detail" onClick={() => onOpenPreview({ type: "staffing", item: assignment })} disabled={disabled} aria-label={`${assignment.name}の体制明細を表示`}><span className="member-avatar">{assignment.name.slice(0, 1)}</span><span><span className="staffing-name-line"><strong>{assignment.name}</strong><b className={`staffing-mode-badge mode-${assignment.workMode}`}>{staffingModeIcon(assignment.workMode)} {assignment.workMode}</b></span><small>{assignment.phone || "電話番号未登録"}・{assignment.location || assignment.workMode}・{formatDateTimeRange(fromMinutes(start), fromMinutes(end))}</small></span></button></div><div className="gantt-action-cell staffing-action-cell" aria-hidden="true" /><div className="gantt-lane" style={{ backgroundSize: `${100 / Math.max(1, ticks.length - 1)}% 100%` }}><div className={`staffing-gantt-bar mode-${assignment.workMode} ${dragging ? "dragging" : ""} ${disabled ? "disabled" : ""}`} style={{ left: `${((start - rangeStart) / duration) * 100}%`, width: `${((end - start) / duration) * 100}%` }}><button type="button" className="staffing-gantt-content" onPointerDown={(event) => beginTimeDrag(event, assignment.id, "staffing", "move", savedStart, savedEnd)} onPointerMove={moveTimeDrag} onPointerUp={endTimeDrag} onPointerCancel={endTimeDrag} onClick={() => { if (suppressClickRef.current) { suppressClickRef.current = false; return; } onEditStaffing(assignment); }} disabled={disabled} aria-label={`${assignment.name}${editable ? "の対応時間帯をドラッグで移動。クリックで編集" : "の体制明細を表示"}`} title={editable ? "左右にドラッグして対応時間帯を移動" : "クリックで明細を表示"}><strong>{staffingModeIcon(assignment.workMode)} {assignment.workMode}・{assignment.name}</strong><span>{assignment.location || assignment.note || formatDateTimeRange(fromMinutes(start), fromMinutes(end))}</span></button><button className="gantt-resize-handle start" onPointerDown={(event) => beginTimeDrag(event, assignment.id, "staffing", "start", savedStart, savedEnd)} onPointerMove={moveTimeDrag} onPointerUp={endTimeDrag} onPointerCancel={endTimeDrag} disabled={disabled} aria-label={`${assignment.name}の対応開始時刻をドラッグで変更`} title="対応開始時刻を変更" /><button className="gantt-resize-handle end" onPointerDown={(event) => beginTimeDrag(event, assignment.id, "staffing", "end", savedStart, savedEnd)} onPointerMove={moveTimeDrag} onPointerUp={endTimeDrag} onPointerCancel={endTimeDrag} disabled={disabled} aria-label={`${assignment.name}の対応終了時刻をドラッグで変更`} title="対応終了時刻を変更" /></div></div></div>;
    })}
  </div></div>;
}

function setCurrentDateTime(button: HTMLButtonElement, fieldName: string) {
  const input = button.form?.elements.namedItem(fieldName);
  if (!(input instanceof HTMLInputElement)) return;
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  input.value = local.toISOString().slice(0, 16);
  input.focus();
}

function setPlannedDuration(button: HTMLButtonElement, minutes: number) {
  const form = button.form;
  const dateInput = form?.elements.namedItem("workDate");
  const timeInput = form?.elements.namedItem("startTime");
  const endDateInput = form?.elements.namedItem("endDate");
  const endTimeInput = form?.elements.namedItem("endTime");
  if (!(dateInput instanceof HTMLInputElement) || !(timeInput instanceof HTMLInputElement) || !(endDateInput instanceof HTMLInputElement) || !(endTimeInput instanceof HTMLInputElement) || !dateInput.value || !timeInput.value) return;
  const endAt = fromMinutes(toMinutes(`${dateInput.value}T${timeInput.value}`) + minutes);
  endDateInput.value = endAt.slice(0, 10);
  endTimeInput.value = endAt.slice(11, 16);
  endTimeInput.focus();
}

function CopyWorkModal({ work, saving, onClose, onSubmit }: { work: ReleaseWork; saving: boolean; onClose: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  const detailCount = work.timeline.length + work.staffing.length + (work.serverStates?.length ?? 0) + work.approvals.length + work.links.length;
  return <div className="modal-backdrop" role="presentation" onMouseDown={onClose}><div className="modal copy-work-modal" role="dialog" aria-modal="true" aria-labelledby="copy-work-title" onMouseDown={(event) => event.stopPropagation()}><div className="modal-head"><div><span className="section-kicker">COPY RELEASE WORK</span><h2 id="copy-work-title">作業をコピー</h2></div><button onClick={onClose} aria-label="閉じる" disabled={saving}>×</button></div><form onSubmit={onSubmit}>
    <div className="field-row"><label>SystemID<input name="systemId" defaultValue={work.release.systemId} required /></label><label>作業名<input name="name" defaultValue={`${work.release.name}（コピー）`} required autoFocus /></label></div>
    <div className="field-row"><label>プロジェクト番号（任意）<input name="projectNumber" defaultValue={work.release.projectNumber} placeholder="例：PJ-2026-001" /></label><label>環境<select name="environment" defaultValue={work.release.environment}><option>Production</option><option>Staging</option><option>Development</option></select></label></div>
    <label>新しい作業日時<input name="releaseDate" type="datetime-local" defaultValue={work.release.releaseDate.replace(" ", "T")} required /></label>
    <label>責任者<input name="manager" defaultValue={work.release.manager} required /></label>
    <div className="copy-summary"><strong>{detailCount}件の明細をコピー</strong><span>作業工程 {work.timeline.length}件・サーバ状態 {work.serverStates?.length ?? 0}件・当日体制 {work.staffing.length}件・申請物 {work.approvals.length}件・関連リンク {work.links.length}件</span><p>予定日時と期限は新しい作業日に合わせて移動します。作業実績・進捗・申請状態は初期化し、申請リンクは空欄にします。</p></div>
    <div className="modal-actions"><button type="button" className="ghost-button" onClick={onClose} disabled={saving}>キャンセル</button><button type="submit" className="primary-button" disabled={saving}>{saving ? "コピー中" : "コピーを作成"}</button></div>
  </form></div></div>;
}

function DeleteConfirmModal({ work, saving, onClose, onConfirm }: { work: ReleaseWork; saving: boolean; onClose: () => void; onConfirm: () => void }) {
  const detailCount = work.timeline.length + work.staffing.length + (work.serverStates?.length ?? 0) + work.approvals.length + work.links.length;
  return <div className="modal-backdrop" role="presentation" onMouseDown={onClose}><div className="modal delete-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="delete-confirm-title" aria-describedby="delete-confirm-description" onMouseDown={(event) => event.stopPropagation()}><div className="modal-head"><div><span className="section-kicker danger">DELETE RELEASE WORK</span><h2 id="delete-confirm-title">リリース作業を削除しますか？</h2></div><button onClick={onClose} aria-label="閉じる" disabled={saving}>×</button></div><div className="delete-confirm-body"><strong>{work.release.name}</strong><p id="delete-confirm-description">タイムチャート、当日体制、申請物、関連リンクを含む{detailCount}件の明細も削除されます。この操作は取り消せません。</p></div><div className="modal-actions"><button type="button" className="ghost-button" onClick={onClose} disabled={saving}>キャンセル</button><button type="button" className="danger-button solid" onClick={onConfirm} disabled={saving}>{saving ? "削除中" : "作業を削除する"}</button></div></div></div>;
}

function ItemModal({ type, editTarget, timelineItems, serverStates, timelineGroups, releaseDate, staffing: staffingOptions, approvals, links, approvalCategories, formError, saving, onClose, onSubmit, onRequestDelete }: { type: ModalType; serverStates: ServerStatePeriod[]; timelineItems: TimelineItem[]; timelineGroups: TimelineGroup[]; editTarget: EditTarget | null; releaseDate?: string; staffing: StaffingAssignment[]; approvals: ApprovalItem[]; links: ResourceLink[]; approvalCategories: Category[]; formError: string; saving: boolean; onClose: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void; onRequestDelete: (target: DetailTarget) => void }) {
  const work = editTarget?.type === "work" ? editTarget.item : null;
  const timelineGroup = editTarget?.type === "timelineGroup" ? editTarget.item : null;
  const staffing = editTarget?.type === "staffing" ? editTarget.item : null;
  const serverState = editTarget?.type === "serverState" ? editTarget.item : null;
  const stateComponentOptions = type === "serverState"
    ? [...new Set([...timelineItems.map((item) => item.component), ...serverStates.map((item) => item.component)].filter(Boolean))]
    : [];
  const serverStartAt = serverState?.startAt || releaseDate?.replace(" ", "T") || "";
  const serverEndAt = serverState?.endAt || (serverStartAt ? fromMinutes(toMinutes(serverStartAt) + 60) : "");
  const timeline = editTarget?.type === "timeline" ? editTarget.item : null;
  const dependencyOptions = type === "timeline" ? timelineItems.filter((item) => item.id !== timeline?.id) : [];
  const componentOptions = type === "timeline"
    ? [...new Set(timelineItems.map((item) => item.component?.trim()).filter((name): name is string => Boolean(name)))]
    : [];
  const [timelineKind, setTimelineKind] = useState<TimelineKind>(timeline?.kind || "作業");
  const approval = editTarget?.type === "approval" ? editTarget.item : null;
  const link = editTarget?.type === "link" ? editTarget.item : null;
  const releaseStartAt = releaseDate?.replace(" ", "T") || "";
  const staffingStartAt = staffing?.startAt || releaseStartAt;
  const staffingEndAt = staffing?.endAt || (staffingStartAt ? fromMinutes(toMinutes(staffingStartAt) + 8 * 60) : "");
  const staffingMode = normalizeStaffingMode(staffing?.workMode, staffing?.location);
  const staffingModes: StaffingMode[] = ["現地", "リモート", "オンコール", "その他"];
  const plannedStartAt = timeline?.startAt || releaseStartAt;
  const plannedEndAt = timeline?.endAt || (plannedStartAt ? fromMinutes(toMinutes(plannedStartAt) + 30) : "");
  const editing = Boolean(work || staffing || timeline || approval || link || timelineGroup || serverState);
  const title = type === "serverState" ? (serverState ? "サーバ状態を編集" : "サーバ状態を追加") : type === "timelineGroup" ? (timelineGroup ? "グループ名を編集" : "作業グループを追加") : work ? "リリース作業を編集" : staffing ? "体制メンバーを編集" : timeline ? "作業明細を編集" : approval ? "申請物を編集" : link ? "リンク情報を編集" : type === "work" ? "リリース作業を登録" : type === "staffing" ? "体制メンバーを追加" : type === "timeline" ? "作業明細を追加" : type === "approval" ? "申請物を追加" : "リンクを追加";
  return <div className="modal-backdrop" role="presentation" onMouseDown={onClose}><div className={`modal ${type === "timeline" ? "timeline-edit-modal" : ""}`} role="dialog" aria-modal="true" aria-labelledby="modal-title" onMouseDown={(event) => event.stopPropagation()}><div className="modal-head"><div><span className="section-kicker">{editing ? "EDIT ITEM" : type === "work" ? "NEW RELEASE WORK" : "NEW ITEM"}</span><h2 id="modal-title">{title}</h2></div><button onClick={onClose} aria-label="閉じる">×</button></div><form onSubmit={onSubmit}>
    {formError && <div className="form-error" role="alert"><strong>入力内容を保存できません</strong><span>{formError}</span></div>}
    {type === "work" && <><div className="field-row"><label>SystemID<input name="systemId" defaultValue={work?.systemId} placeholder="例：PAYMENT" required autoFocus /></label><label>作業名<input name="name" defaultValue={work?.name} placeholder="例：決済基盤アップデート" required /></label></div><div className="field-row"><label>プロジェクト番号（任意）<input name="projectNumber" defaultValue={work?.projectNumber} placeholder="例：PJ-2026-001" /></label><label>環境<select name="environment" defaultValue={work?.environment || "Production"}><option>Production</option><option>Staging</option><option>Development</option></select></label></div><label>作業日時<input name="releaseDate" type="datetime-local" defaultValue={work?.releaseDate.replace(" ", "T")} required /></label><label>責任者<input name="manager" defaultValue={work?.manager} placeholder="例：田中" required /></label>{work && <label>状態<select name="status" defaultValue={work.status}><option>準備中</option><option>進行中</option><option>完了</option></select></label>}<p className="form-hint">{work ? "作業の基本情報を更新します。紐づく明細は保持されます。" : "登録後にタイムチャート・申請物・資料を追加します。"}</p></>}
    {type === "staffing" && <><div className="field-row"><label>氏名<input name="name" defaultValue={staffing?.name} placeholder="例：佐藤" required autoFocus /></label><label>電話番号<input name="phone" type="tel" defaultValue={staffing?.phone} placeholder="例：090-1234-5678" /></label></div><fieldset className="staffing-mode-fieldset"><legend>対応形態</legend><div className="staffing-mode-options">{staffingModes.map((mode) => <label className={`staffing-mode-option mode-${mode}`} key={mode}><input type="radio" name="workMode" value={mode} defaultChecked={staffingMode === mode} /><span><b>{staffingModeIcon(mode)}</b><strong>{mode}</strong></span></label>)}</div></fieldset><div className="field-row"><label>対応開始日時<input name="startAt" type="datetime-local" defaultValue={staffingStartAt} required /></label><label>対応終了日時<input name="endAt" type="datetime-local" defaultValue={staffingEndAt} required /></label></div><p className="field-help">新規追加時は当日作業の開始から8時間を初期表示します。</p><label>場所・拠点・補足（任意）<input name="location" defaultValue={staffing?.location} placeholder="例：名古屋、在宅、連絡先待機" /></label><label>役割・補足<input name="note" defaultValue={staffing?.note} placeholder="例：作業責任者、一次連絡先" /></label></>}
    {type === "timeline" && <><div className="field-row timeline-main-fields"><label>作業タイトル<input name="title" defaultValue={timeline?.title} placeholder="例：本番デプロイ" required autoFocus /></label><label>担当者<input name="owner" list="staffing-owner-options" defaultValue={timeline?.owner} placeholder="当日体制から選択または入力" required /></label><label>対象コンポーネント（任意）<input name="component" list="timeline-component-options" defaultValue={timeline?.component} maxLength={80} placeholder="例：APサーバ" /></label>
      <datalist id="timeline-component-options">{componentOptions.map((name) => <option key={name} value={name} />)}</datalist><datalist id="staffing-owner-options">{staffingOptions.map((assignment) => <option value={assignment.name} key={assignment.id}>{assignment.location}</option>)}</datalist></div><label>内容（任意）<textarea name="content" defaultValue={timeline?.content} rows={3} placeholder="具体的な作業内容や確認事項" /></label><div className="field-row timeline-classification"><label>種別<select name="kind" value={timelineKind} onChange={(event) => setTimelineKind(event.target.value as TimelineKind)}><option>作業</option><option>申請物</option></select></label><label>区分<select name="plan" defaultValue={timeline?.plan || "本線"}><option>本線</option><option>コンチプラン</option></select></label><label>状態<select name="status" defaultValue={timeline?.status || "未着手"}><option>未着手</option><option>進行中</option><option>完了</option></select></label><label>作業グループ<select name="groupId" defaultValue={timeline?.groupId ?? ""}><option value="">未分類</option>{timelineGroups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label></div>{timelineKind === "申請物" && <label>紐づける申請物（任意）<select name="approvalId" defaultValue={timeline?.approvalId ? String(timeline.approvalId) : ""}><option value="">紐づけなし</option>{approvals.map((item) => <option value={item.id} key={item.id}>{item.title}（{item.status}）</option>)}</select></label>}{timelineKind === "申請物" && !approvals.length && <p className="field-help">申請物一覧へ申請を登録すると、ここから紐づけを選択できます。</p>}{timelineKind === "作業" && <label>紐づける手順書・関連リンク（任意）<select name="resourceLinkId" defaultValue={timeline?.resourceLinkId ? String(timeline.resourceLinkId) : ""}><option value="">紐づけなし</option>{links.map((item) => <option value={item.id} key={item.id}>{item.title}（{item.category}）</option>)}</select></label>}{timelineKind === "作業" && !links.length && <p className="field-help">手順書・関連リンクを登録すると、ここから紐づけを選択できます。</p>}<p className="field-help">担当者は当日体制の登録メンバーから選択できます。未登録の名前も直接入力できます。</p><div className="timeline-time-fields"><fieldset className="time-fieldset"><legend>予定</legend><div className="field-row planned-time-fields"><label>作業日<input name="workDate" type="date" defaultValue={plannedStartAt.slice(0, 10)} required /></label><label>終了日<input name="endDate" type="date" defaultValue={plannedEndAt.slice(0, 10)} required /></label><label>開始時刻<input name="startTime" type="time" step="300" defaultValue={plannedStartAt.slice(11, 16)} required /></label><label>終了時刻<input name="endTime" type="time" step="300" defaultValue={plannedEndAt.slice(11, 16)} required /></label></div><div className="duration-presets"><span>開始から</span>{[15, 30, 60].map((minutes) => <button type="button" key={minutes} onClick={(event) => setPlannedDuration(event.currentTarget, minutes)}>＋{minutes}分</button>)}</div><p className="field-help">作業日と開始時刻は親作業の予定日時を初期表示します。日を跨ぐ場合は終了日を変更できます。</p></fieldset><fieldset className="time-fieldset actual"><legend>実績（任意）</legend><div className="field-row"><div className="actual-datetime-field"><label>実績開始日時<input name="actualStartAt" type="datetime-local" defaultValue={timeline?.actualStartAt} /></label><button type="button" className="set-now-button" onClick={(event) => setCurrentDateTime(event.currentTarget, "actualStartAt")}>◷ 今を開始に設定</button></div><div className="actual-datetime-field"><label>実績終了日時<input name="actualEndAt" type="datetime-local" defaultValue={timeline?.actualEndAt} /></label><button type="button" className="set-now-button" onClick={(event) => setCurrentDateTime(event.currentTarget, "actualEndAt")}>◷ 今を終了に設定</button></div></div><p className="field-help">作業中は実績開始のみ入力できます。</p></fieldset></div></>}
    {type === "serverState" && <>
      <label>対象コンポーネント<input name="stateComponent" list="server-component-options" defaultValue={serverState?.component} maxLength={80} placeholder="例：APサーバ" required autoFocus /></label>
      <datalist id="server-component-options">{stateComponentOptions.map((name) => <option value={name} key={name} />)}</datalist>
      <label>状態<input name="serverStatus" list="server-status-options" defaultValue={serverState?.status} maxLength={80} placeholder="例：PP停止" required /></label>
      <datalist id="server-status-options"><option value="PP停止" /><option value="PP起動" /></datalist>
      <div className="field-row"><label>開始日時<input name="startAt" type="datetime-local" defaultValue={serverStartAt} required /></label><label>終了日時<input name="endAt" type="datetime-local" defaultValue={serverEndAt} required /></label></div>
    </>}
    {type === "timelineGroup" && <><label>グループ名<input name="groupName" defaultValue={timelineGroup?.name} required maxLength={40} autoFocus placeholder="例：GroupA" readOnly={saving} /></label>
      {demoMode && <p className="field-help">デモの変更はページを再読み込みするまで有効です。</p>}</>}
    {type === "approval" && <><label>申請名<input name="title" defaultValue={approval?.title} required autoFocus /></label><label>申請種別（任意）<input name="category" list="approval-category-options" defaultValue={approval?.category} placeholder="候補から選択または手入力" /></label><datalist id="approval-category-options">{approvalCategories.map((category) => <option value={category.name} key={category.id}>{category.description}</option>)}</datalist><p className="field-help">管理画面の候補から選択できます。候補にない種別も直接入力できます。</p><div className="field-row"><label>担当者<input name="owner" defaultValue={approval?.owner} required /></label><label>状態<select name="status" defaultValue={approval?.status || "未申請"}><option>未申請</option><option>申請中</option><option>回付済</option><option>結了済</option></select></label></div><label>期限<input name="due" type="date" defaultValue={approval?.due || releaseDate?.slice(0, 10)} required /></label><label>備考（任意）<textarea name="note" defaultValue={approval?.note} rows={3} placeholder="申請時の注意点や補足" /></label><UrlInputField label="申請リンク（任意）" defaultValue={approval?.url} /></>}
    {type === "link" && <><label>タイトル<input name="title" defaultValue={link?.title} required autoFocus /></label><label>カテゴリ<input name="category" defaultValue={link?.category} placeholder="手順書" required /></label><label>説明<input name="description" defaultValue={link?.description} required /></label><label>備考（任意）<textarea name="note" defaultValue={link?.note} rows={3} placeholder="利用時の注意点や補足" /></label><UrlInputField label="URL（任意）" defaultValue={link?.url} /></>}
    {type === "timeline" && <div className="timeline-dependency-fields">
      {([{ name: "predecessorIds", label: "前提作業（任意）" }, { name: "successorIds", label: "後続作業（任意）" }] as const).map(({ name, label }) => (
        <fieldset className="time-fieldset" key={name}>
          <legend>{label}</legend>
          {dependencyOptions.length ? <div className="successor-options">{dependencyOptions.map((item) => {
            const checked = name === "predecessorIds"
              ? timeline !== null && item.successorIds?.includes(timeline.id)
              : timeline?.successorIds?.includes(item.id);
            return <label key={item.id}>
              <input type="checkbox" name={name} value={item.id} defaultChecked={checked} />
              <span>{item.title} <small>（{item.plan}）</small></span>
            </label>;
          })}</div> : <p className="field-help">接続できる作業明細がありません。</p>}
        </fieldset>
      ))}
    </div>}
    <div className="modal-actions modal-actions-split">{editTarget && editTarget.type !== "work" && editTarget.type !== "timelineGroup" ? <button type="button" className="danger-button" onClick={() => onRequestDelete(editTarget)} disabled={saving}>この明細を削除</button> : <span />}<span><button type="button" className="ghost-button" onClick={onClose}>キャンセル</button><button type="submit" className="primary-button" disabled={saving}>{saving ? "保存中" : editing ? "変更を保存" : type === "work" ? "登録して明細へ" : "追加する"}</button></span></div>
  </form></div></div>;
}

function UrlInputField({ label, defaultValue }: { label: string; defaultValue?: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState("");
  async function pasteUrl() {
    try {
      if (!navigator.clipboard?.readText) throw new Error("unsupported");
      const value = await navigator.clipboard.readText();
      if (inputRef.current) inputRef.current.value = value;
      setMessage(value ? "クリップボードから貼り付けました" : "クリップボードは空です");
    } catch {
      setMessage("クリップボードを読み取れませんでした");
    }
  }
  function encodeUrl() {
    const input = inputRef.current;
    if (!input) return;
    try {
      input.value = encodeURI(decodeURI(input.value));
    } catch {
      input.value = encodeURI(input.value);
    }
    setMessage("URLをエンコードしました");
  }
  return <div className="url-input-field"><label>{label}<input ref={inputRef} name="url" inputMode="url" defaultValue={defaultValue} placeholder="後から登録できます" /></label><div className="url-tool-actions"><button type="button" onClick={() => void pasteUrl()}>クリップボードからペースト</button><button type="button" onClick={encodeUrl}>URLエンコード</button>{message && <span role="status">{message}</span>}</div></div>;
}

function PreviewModal({ preview, editable, timelineItems, onClose, onEdit, onRequestDelete }: { preview: PreviewItem; editable: boolean; timelineItems: TimelineItem[]; onClose: () => void; onEdit: (target: EditTarget) => void; onRequestDelete: (target: DetailTarget) => void }) {
  const successors = preview.type === "timeline" ? timelineItems.filter((item) => preview.item.successorIds?.includes(item.id)) : [];
  const predecessors = preview.type === "timeline" ? timelineItems.filter((item) => item.successorIds?.includes(preview.item.id)) : [];
  const title = preview.type === "staffing" ? preview.item.name : preview.type === "serverState" ? preview.item.status : preview.item.title;
  const kicker = preview.type === "timeline" ? "TIMELINE DETAIL" : preview.type === "staffing" ? "STAFFING DETAIL" : preview.type === "approval" ? "APPROVAL DETAIL" : preview.type === "serverState" ? "サーバ状態（予定）" : "RESOURCE DETAIL";
  const externalUrl = preview.type === "approval" || preview.type === "link" ? preview.item.url : "";
  return <div className="modal-backdrop" role="presentation" onMouseDown={onClose}><div className="modal preview-modal" role="dialog" aria-modal="true" aria-labelledby="preview-title" onMouseDown={(event) => event.stopPropagation()}><div className="modal-head"><div><span className="section-kicker">{kicker}</span><h2 id="preview-title">{title}</h2></div><button onClick={onClose} aria-label="閉じる">×</button></div><div className="preview-body">
    {preview.type === "timeline" ? <><div className="preview-status"><span className={`tag status-${preview.item.status}`}>{preview.item.status}</span><span className="preview-category">{preview.item.kind || "作業"}・{preview.item.plan}</span></div>{preview.item.content && <p>{preview.item.content}</p>}<dl>{preview.item.component && <div><dt>対象コンポーネント</dt><dd>{preview.item.component}</dd></div>}<div><dt>担当者</dt><dd>{preview.item.owner}</dd></div><div><dt>予定</dt><dd>{formatDateTimeRange(preview.item.startAt, preview.item.endAt)}</dd></div><div><dt>実績</dt><dd>{preview.item.actualStartAt ? preview.item.actualEndAt ? formatDateTimeRange(preview.item.actualStartAt, preview.item.actualEndAt) : `${formatDateTime(preview.item.actualStartAt)}–進行中` : "未入力"}</dd></div>{predecessors.length > 0 && <div><dt>前提作業</dt><dd>{predecessors.map((item) => item.title).join("、")}</dd></div>}{successors.length > 0 && <div><dt>後続作業</dt><dd>{successors.map((item) => item.title).join("、")}</dd></div>}</dl></>
      : preview.type === "staffing" ? <><dl><div><dt>対応形態</dt><dd><span className={`staffing-mode-badge mode-${preview.item.workMode}`}>{staffingModeIcon(preview.item.workMode)} {preview.item.workMode}</span></dd></div><div><dt>電話番号</dt><dd>{preview.item.phone || "未登録"}</dd></div><div><dt>場所・拠点</dt><dd>{preview.item.location || preview.item.workMode}</dd></div><div><dt>対応時間</dt><dd>{formatDateTimeRange(preview.item.startAt, preview.item.endAt)}</dd></div></dl>{preview.item.note && <div className="preview-note"><strong>備考</strong><p>{preview.item.note}</p></div>}</>
      : preview.type === "serverState" ? <dl><div><dt>対象コンポーネント</dt><dd>{preview.item.component}</dd></div><div><dt>予定</dt><dd>{formatDateTimeRange(preview.item.startAt, preview.item.endAt)}</dd></div></dl>
      : preview.type === "approval" ? <><div className="preview-status"><span className={`tag status-${preview.item.status}`}>{preview.item.status}</span>{preview.item.category && <span className="preview-category">{preview.item.category}</span>}</div><dl><div><dt>担当者</dt><dd>{preview.item.owner}</dd></div><div><dt>期限</dt><dd>{formatDueDate(preview.item.due)}</dd></div></dl>{preview.item.note && <div className="preview-note"><strong>備考</strong><p>{preview.item.note}</p></div>}</>
      : <><span className="preview-category">{preview.item.category}</span><p>{preview.item.description}</p>{preview.item.note && <div className="preview-note"><strong>備考</strong><p>{preview.item.note}</p></div>}</>}
    <div className="modal-actions modal-actions-split">{editable ? <button type="button" className="danger-button" onClick={() => onRequestDelete(preview)}>削除</button> : <span />}<span>{editable && <button type="button" className="ghost-button" onClick={() => onEdit(preview)}>情報を編集</button>}{(preview.type === "approval" || preview.type === "link") && (externalUrl ? <a className="primary-button modal-link-button" href={externalUrl} target="_blank" rel="noopener noreferrer">そのまま開く ↗</a> : <span className="link-unregistered">リンク未登録</span>)}</span></div>
  </div></div></div>;
}

function DetailDeleteConfirmModal({ target, saving, onClose, onConfirm }: { target: DetailTarget; saving: boolean; onClose: () => void; onConfirm: () => void }) {
  const typeName = target.type === "timeline" ? "タイムチャート" : target.type === "serverState" ? "サーバ状態" : target.type === "staffing" ? "当日体制" : target.type === "approval" ? "申請物" : "手順書・関連リンク";
  const title = target.type === "serverState" ? `${target.item.component}・${target.item.status}` : target.type === "staffing" ? target.item.name : target.item.title;
  return <div className="modal-backdrop" role="presentation" onMouseDown={onClose}><div className="modal delete-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="detail-delete-title" onMouseDown={(event) => event.stopPropagation()}><div className="modal-head"><div><span className="section-kicker danger">DELETE DETAIL</span><h2 id="detail-delete-title">{typeName}を削除しますか？</h2></div><button onClick={onClose} aria-label="閉じる" disabled={saving}>×</button></div><div className="delete-confirm-body"><strong>{title}</strong><p>この明細を削除します。申請物を削除した場合、タイムチャートとの紐づけも解除されます。この操作は取り消せません。</p></div><div className="modal-actions"><button type="button" className="ghost-button" onClick={onClose} disabled={saving}>キャンセル</button><button type="button" className="danger-button solid" onClick={onConfirm} disabled={saving}>{saving ? "削除中" : "削除する"}</button></div></div></div>;
}
