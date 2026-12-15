// Every text the pane shows or asks Claude for, per language; `/split-view lang fr|en` picks one per person.
export type Lang = 'fr' | 'en'

export const isLang = (value: unknown): value is Lang => value === 'fr' || value === 'en'

type Texts = {
  questions: string
  commands: string
  tokens: string
  performance: string
  untitled: string
  noQuestions: string
  noCommands: string
  moreLines: (count: number) => string
  days: string[]
  // What the call does when Claude wrote no description: a verb first.
  tool: Record<string, (text: (key: string) => string, file: string) => string>
  mcpTool: (tool: string, server: string) => string
  anyTool: (tool: string) => string
  // The rule on tool descriptions sent to Claude.
  descriptionRule: string
  titleSystem: string
  titlePrompt: (prompt: string) => string
}

export const TEXT: Record<Lang, Texts> = {
  fr: {
    questions: 'Questions',
    commands: 'Commandes',
    tokens: 'Tokens & contexte',
    performance: 'Performance',
    untitled: 'Session sans titre',
    noQuestions: 'Aucune question.',
    noCommands: 'Aucune commande.',
    moreLines: count => `… ${count} lignes de plus`,
    days: ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'],
    tool: {
      Read: (_, file) => `Lit ${file}`,
      Edit: (_, file) => `Modifie ${file}`,
      Write: (_, file) => `Écrit ${file}`,
      NotebookEdit: (_, file) => `Modifie le notebook ${file}`,
      Grep: text => `Cherche "${text('pattern')}"`,
      Glob: text => `Liste ${text('pattern')}`,
      WebFetch: text => `Lit la page ${text('url')}`,
      WebSearch: text => `Cherche sur le web "${text('query')}"`,
      Skill: text => `Lance le skill ${text('skill')}`,
      AskUserQuestion: () => 'Pose une question',
      ToolSearch: text => `Charge les tools ${text('query').replace(/^select:/, '')}`,
      TodoWrite: () => 'Met à jour la liste des tâches',
      Agent: () => 'Lance un agent',
      SendMessage: () => 'Envoie un message à un agent',
      Monitor: () => 'Surveille une tâche',
      ScheduleWakeup: () => 'Programme un réveil',
    },
    mcpTool: (tool, server) => `Appelle ${tool} (${server})`,
    anyTool: tool => `Utilise ${tool}`,
    descriptionRule:
      "- Write every tool `description` (Bash, Agent, …) in French, starting with a verb in the present tense: the pane shows it as the command's summary, so the user must know from it alone what you did. Name the action, its target and why when not obvious (« Lance les tests d'intégration de CreateBankingConnection », « Vérifie les types de apps/api après le renommage »), never a bare « Lance bash » or « Lance les tests ».",
    titleSystem:
      'Tu nommes des sessions de travail. Réponds par le titre seul : 3 à 6 mots, en français, sans guillemets ni point final.',
    titlePrompt: prompt => `Première demande de la session :\n${prompt}`,
  },
  en: {
    questions: 'Questions',
    commands: 'Commands',
    tokens: 'Tokens & context',
    performance: 'Performance',
    untitled: 'Untitled session',
    noQuestions: 'No questions yet.',
    noCommands: 'No commands yet.',
    moreLines: count => `… ${count} more lines`,
    days: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    tool: {
      Read: (_, file) => `Reads ${file}`,
      Edit: (_, file) => `Edits ${file}`,
      Write: (_, file) => `Writes ${file}`,
      NotebookEdit: (_, file) => `Edits the notebook ${file}`,
      Grep: text => `Searches "${text('pattern')}"`,
      Glob: text => `Lists ${text('pattern')}`,
      WebFetch: text => `Reads the page ${text('url')}`,
      WebSearch: text => `Searches the web for "${text('query')}"`,
      Skill: text => `Runs the skill ${text('skill')}`,
      AskUserQuestion: () => 'Asks a question',
      ToolSearch: text => `Loads the tools ${text('query').replace(/^select:/, '')}`,
      TodoWrite: () => 'Updates the task list',
      Agent: () => 'Starts an agent',
      SendMessage: () => 'Sends a message to an agent',
      Monitor: () => 'Watches a task',
      ScheduleWakeup: () => 'Schedules a wake-up',
    },
    mcpTool: (tool, server) => `Calls ${tool} (${server})`,
    anyTool: tool => `Uses ${tool}`,
    descriptionRule:
      '- Write every tool `description` (Bash, Agent, …) in English, starting with a verb in the present tense: the pane shows it as the command\'s summary, so the user must know from it alone what you did. Name the action, its target and why when not obvious ("Runs the CreateBankingConnection integration tests", "Checks apps/api types after the rename"), never a bare "Runs bash" or "Runs the tests".',
    titleSystem:
      'You name work sessions. Answer with the title alone: 3 to 6 words, in English, no quotes, no final period.',
    titlePrompt: prompt => `First request of the session:\n${prompt}`,
  },
}
