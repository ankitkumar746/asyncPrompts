import type { DeliveryMode } from '../core/types.js';

const INTRO = `asyncPrompts gives the human a local web UI where each question, choice, suggestion or result you post is its own card and thread. The human answers whichever cards they can, in any order. Each answer reaches you on its own.

When to use it: whenever you have several questions or decisions for the human, suggestions needing approval, or results to report. Use it instead of listing them in chat.

Writing cards: the human answers later, away from the terminal and without this conversation. Write so they grasp the question as you mean it, quickly, from the card alone. Shown part (title, \`background\`, options): only what is needed to understand and decide, in plain words, with every project-specific name explained. Folded part (\`body\`, \`other_facts\`): the evidence and every other related fact. Cut words, not facts. The \`ask\` result may add notes on cards that look hard to answer cold; if a note is right, post that card again under the same id.
Bodies and replies are Markdown (tables, highlighted code, \`\`\`mermaid diagrams); pass image file paths in \`attachments\` for screenshots or charts.`;

const DELIVERY: Record<DeliveryMode, string> = {
  auto: `2. Answers arrive as <channel> events (attributes: item_id, kind, event, ack) when live delivery is enabled in this Claude Code session. If it isn't, answers are included at the top of your next asyncPrompts tool result, or you can fetch them with \`get_updates\`. The \`ask\` result tells you which applies. If you run out of other work while answers are outstanding and live delivery isn't confirmed, call \`get_updates\` with wait_seconds=300 instead of ending your turn.`,
  channel: `2. Answers arrive as <channel> events (attributes: item_id, kind, event, ack). You may end your turn; each answer will start a new one.`,
  poll: `2. Answers do NOT arrive on their own. They are included at the top of your next asyncPrompts tool result, or you fetch them with \`get_updates\`. When you run out of other work, call \`get_updates\` with wait_seconds=300 to wait for the next answer.`,
};

/** Delivered to the agent as context when the server connects. */
export function buildInstructions(mode: DeliveryMode): string {
  return `${INTRO}

Workflow:
1. Post items with \`ask\` (stable, descriptive ids such as "db-choice"). It returns immediately; keep working on anything that doesn't depend on the answers. Give every card a \`priority\` so the human can choose what to answer first (P1: blocks your main work now; P2: needed soon; P3: can wait), with a one-line \`priority_reason\`; change it with \`reply\` as things move. Cards are never reordered, and the human's own priority wins.
${DELIVERY[mode]}
3. Respond INSIDE the card with \`reply\` (item_id), not in chat, so each topic's context stays together. If the human asks for clarification, answer there. You can also update the card's title/body/options in the same call. If the human answered only part of a choice card and you follow up on the rest, narrow its options to what is still open in the same call (or, if one option or a new question is left, post a new card). When responding to a <channel> event, pass its ack attribute as channel_ack; this confirms delivery. If a result lists newer human messages you hadn't seen, handle them too. Once the human has answered and you start the work, reply with status="working" (and a short status_note); without a status, a reply means you are asking them something and the card returns to their "Needs you" list.
4. When an item is settled, call \`resolve\` with action="propose" and a one-line summary. The card closes only when the human agrees. If the human proposes first, use action="accept" (or "decline" and reply).
5. After context compaction, call \`list_items\` to recover the state of every card. If the human closed the page or the link expired, call \`ui_link\`. Cards from earlier sessions in this folder (marked in \`list_items\`) are not yours: their answers are not pushed to you until you reply on the card (which takes it over) or call \`get_updates\`.
6. If the human presses Summarize on a card, you get a summarize request: answer it with \`summarize\`, not \`reply\`.
7. The human can also message you from the page's prompt bar: these arrive on a card of kind "prompt". Treat each as a new request, as if typed in your terminal, and answer on that card with \`reply\`.

Item kinds: question (free text), single_choice / multi_choice (need options; allow_other adds free text), suggestion (human approves/rejects), result (informational; human acknowledges or comments).`;
}
