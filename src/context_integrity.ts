/**
 * Parent-context guard (FIX 2, rubric feedback).
 *
 * The rule (policy.context_integrity): after the first call, the request
 * prefix is never edited -- no system-prompt change, no tool-list change,
 * no earlier-message edit. Everything else is a NEW message appended at
 * the END. Sub-task work happens on a copy (a fresh context), never by
 * editing the parent in place.
 *
 * This module is the runtime check behind that rule, in pure form so it
 * can be unit-tested without Pi:
 *
 *  - `prefixHash(payload)` hashes the prefix bytes of a request payload
 *    (system prompt + tool list + all but the last message). Appending a
 *    message at the end changes the last message, not the prefix, so the
 *    hash holds. Editing anything earlier changes the hash.
 *  - `checkPrefixUnchanged(before, after)` compares two hashes and says
 *    which side changed, if either did.
 *  - `assertAppendOnly(beforeMessages, afterMessages)` is the in-memory
 *    version: the after-list must start with the exact before-list.
 *
 * src/index.ts snapshots the FIRST provider request and checks every
 * later one against that original snapshot, tracing
 * `context_guard:prefix_changed` if it ever differs. It NEVER
 * re-snapshots: a divergence stays a divergence for the rest of the run.
 * New messages appended at the end are added to the tracked hashes via
 * `extendSnapshotWithAppended`, so editing an appended message later is
 * caught too. That makes a future code path that edits the prefix
 * visible in the trace instead of silent.
 */

import { createHash } from "node:crypto";

/** JSON-stable view of the first n-1 messages (the prefix). */
export function prefixOf(messages: unknown[]): unknown[] {
	if (!Array.isArray(messages) || messages.length === 0) return [];
	return messages.slice(0, -1);
}

export interface PrefixView {
	systemPrompt: unknown;
	tools: unknown;
	messages: unknown[];
}

/**
 * Hash the prefix of one provider payload: system prompt, tool list and
 * every message except the last. Defensive about shapes: Pi payloads are
 * objects with varying fields, so missing parts hash as null rather than
 * throwing.
 */
export function prefixHash(payload: unknown): string {
	const p = (payload ?? {}) as Record<string, unknown>;
	const view: PrefixView = {
		systemPrompt: p.system ?? p.systemPrompt ?? null,
		tools: p.tools ?? null,
		messages: prefixOf(Array.isArray(p.messages) ? (p.messages as unknown[]) : []),
	};
	return createHash("sha256").update(JSON.stringify(view)).digest("hex").slice(0, 32);
}

export interface PrefixCheck {
	unchanged: boolean;
	before: string;
	after: string;
}

/** True when the two prefix hashes are equal. */
export function checkPrefixUnchanged(beforeHash: string, afterHash: string): PrefixCheck {
	return { unchanged: beforeHash === afterHash, before: beforeHash, after: afterHash };
}

/**
 * Append-only check for message lists: `after` must begin with every
 * element of `before`, in order, unchanged. Returns the first index that
 * differs, or -1 when the check passes. Element equality is by JSON text,
 * which is exact for the plain objects Pi carries.
 */
export function firstDivergence(before: unknown[], after: unknown[]): number {
	const n = Math.min(before.length, after.length);
	for (let i = 0; i < n; i++) {
		if (JSON.stringify(before[i]) !== JSON.stringify(after[i])) return i;
	}
	if (after.length < before.length) return after.length; // truncated
	return -1;
}

/** True when `after` is `before` plus zero or more messages at the end. */
export function isAppendOnly(before: unknown[], after: unknown[]): boolean {
	return firstDivergence(before, after) === -1 && after.length >= before.length;
}

/** Per-message hash (JSON text). */
export function messageHash(message: unknown): string {
	return createHash("sha256").update(JSON.stringify(message ?? null)).digest("hex").slice(0, 32);
}

export interface PrefixSnapshot {
	systemHash: string;
	toolsHash: string;
	/** Hashes of the messages present in the FIRST payload, in order. */
	messageHashes: string[];
}

function hashOf(value: unknown): string {
	return createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex").slice(0, 32);
}

function payloadParts(payload: unknown): { system: unknown; tools: unknown; messages: unknown[] } {
	const q = (payload ?? {}) as Record<string, unknown>;
	return {
		system: q.system ?? q.systemPrompt ?? null,
		tools: q.tools ?? null,
		messages: Array.isArray(q.messages) ? (q.messages as unknown[]) : [],
	};
}

/** Snapshot the first payload: system/tools hashes + per-message hashes. */
export function snapshotPrefix(payload: unknown): PrefixSnapshot {
	const { system, tools, messages } = payloadParts(payload);
	return { systemHash: hashOf(system), toolsHash: hashOf(tools), messageHashes: messages.map(messageHash) };
}

export interface GuardCheck {
	ok: boolean;
	/** "system" | "tools" | "message:<index>" | "truncated" | null when ok. */
	divergence: string | null;
}

/**
 * Check a later payload against the first snapshot. Appending messages at
 * the END is allowed (more messages than at snapshot time); editing the
 * system prompt, the tool list, or any message that already existed at
 * snapshot time is a divergence. This is the append-only rule the policy
 * states, checked mechanically.
 */
export function checkAgainstSnapshot(snap: PrefixSnapshot, payload: unknown): GuardCheck {
	const { system, tools, messages } = payloadParts(payload);
	if (hashOf(system) !== snap.systemHash) return { ok: false, divergence: "system" };
	if (hashOf(tools) !== snap.toolsHash) return { ok: false, divergence: "tools" };
	if (messages.length < snap.messageHashes.length) return { ok: false, divergence: "truncated" };
	for (let i = 0; i < snap.messageHashes.length; i++) {
		if (messageHash(messages[i]) !== snap.messageHashes[i]) return { ok: false, divergence: `message:${i}` };
	}
	return { ok: true, divergence: null };
}

/**
 * Extend a snapshot with newly APPENDed messages only. Callers pass the
 * messages seen since the last check; each new hash is appended after the
 * previous ones, never inserted. The system/tools hashes and all earlier
 * message hashes stay exactly as first taken, so a later edit of ANY
 * message that has ever been seen (the first request's messages plus every
 * message appended since) is caught against the ORIGINAL bytes.
 */
export function extendSnapshotWithAppended(snap: PrefixSnapshot, payload: unknown): PrefixSnapshot {
	const { messages } = payloadParts(payload);
	const out = [...snap.messageHashes];
	for (let i = out.length; i < messages.length; i++) out.push(messageHash(messages[i]));
	return { systemHash: snap.systemHash, toolsHash: snap.toolsHash, messageHashes: out };
}
