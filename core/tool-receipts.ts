// The receipts the other tools' engines keep in ~/.modelmancer (<tool>-receipts.jsonl), read for the
// weekly counts: by the Claude Code plugin when the command line shares too, and by the command line.

import type { ToolReceipt } from './community-build'

/** The tools whose engines write a receipts file. */
export const RECEIPT_TOOLS = ['opencode', 'gemini-cli', 'proxy'] as const

const WEEK_MS = 7 * 86400_000

/** The adapters' receipts that ended in the last 7 days. Lines that are not receipts are skipped. */
export function readToolReceipts(io: { read(name: string): string | null }, now: number): ToolReceipt[] {
  const out: ToolReceipt[] = []
  for (const tool of RECEIPT_TOOLS) {
    const text = io.read(`${tool}-receipts.jsonl`)
    if (!text) continue
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const r = JSON.parse(line) as ToolReceipt
        if (r && typeof r === 'object' && typeof r.endedAt === 'number' && r.endedAt > now - WEEK_MS && r.endedAt <= now) out.push({ ...r, tool: typeof r.tool === 'string' ? r.tool : tool })
      } catch {
        // a cut line: skipped
      }
    }
  }
  return out
}
