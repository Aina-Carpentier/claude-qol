import { TEXT } from './i18n'
import type { Lang } from './i18n'

// What the model must do for the pane to work; the mod writes it to ~/.claude/rules/split-view.md.
export const rulesFor = (lang: Lang) =>
  [
    'The user runs the split-view mod: a pane listing your questions and the commands you run.',
    '- Put every question the user must answer on its own line starting with `❓ `: the pane lists exactly these lines.',
    '- The pane keeps only the questions of your last reply: ask again, with `❓ `, any earlier question still unanswered.',
    TEXT[lang].descriptionRule,
    '- Write no text between tool calls (no progress notes): only the final answer, and questions.',
  ].join('\n')
