export type User = { key: string; name: string; displayName: string };
export type Connection = { id: string; site: string; version: string; user: User; planning: string[] };
export type Page<T, Cursor = number> = { items: T[]; partial: boolean; next?: Cursor };
export type Board = { id: number; name: string; type: 'scrum' | 'kanban' };
export type Status = { id: string; name: string; statusCategory: { key: string } };
export type Reference = { key: string; summary: string };
export type Card = Reference & {
  id: string; status: Status; type: string; project: string; subtask: boolean; updated: string;
  assignee: User | null; priority: string; epic?: Reference; sprint?: string;
};
export type Work = Page<Card, { source: string; startAt: number }> & { statuses: Status[]; scope: string; warning?: string };
export type Epic = Reference & { name?: string; done?: boolean };
export type BoardPage = Work | Page<Epic, Work['next']>;
export type Children = Page<Card> & { progress?: { done: number; total: number } };
export type Content = { source: string; html: string };
export type Comment = Content & {
  id: string; author: User; updated: string; visibility?: { type: string; value: string };
};
export type Issue = Card & {
  url: string; description: Content; comments: Page<Comment>; updated: string;
  labels: string[]; components: string[]; links: (Reference & { relation: string })[];
  subtasks: Reference[]; attachments: { id: string; filename: string }[];
  children?: Children;
};
export const KEY = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/;
export const MAX_INPUT = 1_000_000;
export const isMine = (issue: Card, user: User) =>
  !!issue.assignee && (issue.assignee.key && user.key ? issue.assignee.key === user.key : issue.assignee.name === user.name);

export type Choice = { id: string; name: string };
export type Value = string | string[];
export type Values = Record<string, Value>;
export function same(a: unknown, b: unknown) {
  if (Array.isArray(a) && Array.isArray(b)) return JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  return a === b;
}
export type Field = {
  id: string; name: string; required: boolean; value: Value;
  kind: 'text' | 'wiki' | 'date' | 'number' | 'select' | 'multi' | 'labels' | 'user' | 'epic' | 'unsupported';
  options?: Choice[];
};
export type Form = { fields: Field[]; planning: boolean; updated?: string; linkUnavailable?: boolean };
export type Transition = Choice & { to: Status; fields: Field[] };
export type Saved = { key: string; reconciled?: boolean };
export const quarter = /^\d{4}Q[1-4]$/;
export const planningLabel = (label: string) => quarter.test(label) || label === 'low' || label === 'draft';
export function planLabels(labels: string[], next: string) {
  return [...labels.filter(l => !planningLabel(l)), next];
}
