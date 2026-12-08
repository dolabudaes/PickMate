import type { AgentTask } from './agentWorkspace';

const reminderKinds = new Set(['reminder', 'return_reminder', 'warranty_reminder', 'replenishment']);
const nonEnglishScript = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

export function consumerTaskTitle(task: Pick<AgentTask, 'title' | 'kind' | 'conversation_id'>) {
  const title = task.title.trim();
  if (!reminderKinds.has(task.kind)) return title;
  if (/^review the products in your price watch$/i.test(title)) return 'Review watched items';
  if (/^(?:check whether (?:I|we) need to restock|restock check|检查是否需要[补補][货貨])$/i.test(title)) return 'Restock check';
  if (/^(?:(?:decide|choose) (?:which|what) (?:speaker|one)(?: to buy)?|(?:决定|決定|选|選)(?:要)?[买買]哪一(?:个|個|款)?)$/i.test(title)) return 'Choose a speaker';
  if (!task.conversation_id || !nonEnglishScript.test(title)) return title;
  if (task.kind === 'return_reminder' || /退[货貨]期限/.test(title)) return 'Check the return deadline';
  if (task.kind === 'warranty_reminder' || /保修|保固/.test(title)) return 'Check the warranty';
  return 'Shopping reminder';
}
