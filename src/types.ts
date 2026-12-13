export type Route = {
  engine: "cli" | "desktop";
  folder: string;
  project: string;
};
export type Exchange = {
  question: string;
  answer: string;
  error?: string;
  running?: boolean;
};
export type ChatState = {
  route: Route;
  cli: boolean;
  desktop: boolean;
  projects: string[];
  turns: Exchange[];
};
export type Mode = "work" | "branch" | "commit";
export type FileChange = {
  path: string;
  old?: string;
  status: string;
  plus: number;
  minus: number;
  binary: boolean;
  stage: string;
  id: string;
  stamp: string;
};
export type DiffHunk = {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
};
export type Line = {
  kind: "+" | "-" | " " | "@" | "\\";
  text: string;
  left?: number;
  right?: number;
};
export type Note = {
  reviewFor?: string;
  file: string;
  path: string;
  stamp: string;
  line: number;
  side: "LEFT" | "RIGHT";
  startLine?: number;
  startSide?: "LEFT" | "RIGHT";
  body: string;
  code: string;
  stage: string;
};
export type Progress = {
  notes: Record<string, Note>;
  done: Record<string, string>;
  text: Record<string, string>;
};
export type Account = {
  state: "missing" | "signedOut" | "connected" | "expired" | "unavailable";
  login: string;
  users: string[];
  saved: Summary[];
  recent?: Summary[];
};
export const sections = {
  recent: "最近",
  saved: "已置顶",
  mine: "我创建的",
  requested: "待我审查",
  team: "需要我的团队审查",
  merged: "最近合并",
  current: "当前仓库 PR",
} as const;
export type Section = keyof typeof sections;
export type MergeMethod = "merge" | "squash" | "rebase";
export type MergeOptions = {
  methods: MergeMethod[];
  reason: string;
  blocking?: string[];
  notices?: string[];
};
export type Preferences = {
  mergeMethod: MergeMethod;
  compact: boolean;
  visible: Section[];
  sectionOrder?: Section[];
  instructions: string;
  diffMode?: "unified" | "split";
  wordWrap?: boolean;
  wordDiff?: boolean;
  hideWhitespace?: boolean;
  collapseGenerated?: boolean;
  fileTreeWidth?: number;
  fileTreeOpen?: boolean;
};
// Keep only the persisted baseline keys so existing init preference checks stay intact.
export const defaults: Preferences = {
  mergeMethod: "squash",
  compact: false,
  visible: ["mine", "requested", "team", "saved"],
  instructions: "",
};
export type Dashboard = {
  login: string;
  avatar?: string;
  repos: string[];
  mine?: Summary[];
  requested?: Summary[];
  team?: Summary[];
  merged?: Summary[];
  recent?: Summary[];
  current?: Summary[];
  repo: string;
  warnings: string[];
};
export type LoginFlow = {
  id: string;
  state: "waiting" | "done" | "failed";
  code?: string;
};
export type Summary = {
  preview?: {
    body?: string;
    state?: string;
    head?: string;
    base?: string;
    created?: string;
    labels?: string[];
  };
  owner?: string;
  url: string;
  title: string;
  author: string;
  time: string;
};
export type LabelDetail = {
  name: string;
  color?: string;
  description?: string;
};
export type ReviewerState = {
  login: string;
  state:
    | "APPROVED"
    | "CHANGES_REQUESTED"
    | "COMMENTED"
    | "PENDING"
    | "DISMISSED";
  outdated?: boolean;
};
export type Pull = Summary & {
  viewer?: string;
  head: string;
  base: string;
  sha: string;
  state: string;
  body: string;
  labels: string[];
  labelDetails?: LabelDetail[];
  total: number;
  plus: number;
  minus: number;
  auth: boolean;
  baseSha: string;
  hasConflicts?: boolean;
  created?: string;
  reviewers?: string[];
  reviewerStates?: ReviewerState[];
};
export type Extra = {
  commits?: Commit[];
  reviewerStates?: ReviewerState[];
  checks: {
    name: string;
    state: string;
    id?: string;
    kind?: "check" | "status";
    startedAt?: string;
    sha?: string;
    url?: string;
  }[];
  checksPartial?: boolean;
  comments: {
    author: string;
    body: string;
    time: string;
    path?: string;
    line?: number;
    state?: string;
    nodeId?: string;
    diffHunk?: string;
    reactions?: { content: string; count: number }[];
    anchor?: {
      id: string;
      threadId?: string;
      sha?: string;
      originalSha?: string;
      originalLine?: number;
      side?: Note["side"];
      startLine?: number;
      startSide?: Note["side"];
      resolved?: boolean;
      status: "current" | "outdated" | "unverified" | "file";
    };
    replies?: { author: string; body: string; time: string }[];
  }[];
  warnings: string[];
};
export type ReviewFinding = {
  id: string;
  severity: "P0" | "P1" | "P2" | "P3";
  path: string;
  side: "LEFT" | "RIGHT";
  startLine?: number;
  line: number;
  title: string;
  body: string;
  suggestion?: string;
};
export type View = {
  scope: string;
  branch: string;
  base?: string;
  dir?: string;
  mode?: Mode;
  sha?: string;
  baseRef?: string;
  files: FileChange[];
  pr?: Pull;
  progress: Progress;
  session: string;
};
export type Repo = { dir: string; name: string };
export type Init = {
  preferences?: Preferences;
  repos: Repo[];
  last: string;
  auth: boolean;
  saved: Summary[];
};
export type Commit = {
  sha: string;
  title: string;
  author: string;
  time: string;
};
export type Diff = {
  lines: Line[];
  uri?: string;
  notice?: string;
  hunks?: DiffHunk[];
  fileLineCount?: number;
};
