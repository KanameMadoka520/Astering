export type NoteDeletion = { id: number; revision: number }

export const noteDeletionKey = (id: number) => ['arona-note-deletion', id] as const
