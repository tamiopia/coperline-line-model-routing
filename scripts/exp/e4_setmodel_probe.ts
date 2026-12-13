/**
 * E4 — does `pi.setModel` during an agent run apply at the next LLM call?
 *
 * This is the question the whole per-call routing design rests on
 * (KNOWN_GAPS G4). If the answer is no, routing must happen at turn or
 * sub-task boundaries instead.
 *
 * Method: count LLM calls via `before_provider_request`, which fires right
 * before each request with the fully built payload. On call N, call
 * `pi.setModel(target)`. Then compare `payload.model` on call N (expected
 * unchanged — the payload was already built) against call N+1 (changed iff
 * setModel applies to the next call).
 *
 * `payload.model` is used as the authority on which model a call actually
 * used, rather than our own bookkeeping, because that is the value being sent
 * to the provider.
 *
 * This probe is READ-ONLY with respect to the request: every
 * `before_provider_request` handler returns `undefined`, which the docs define
 * as "keeps the payload unchanged". Changing the front of the request would
 * break the cache on every call (request prefix never edited after the first call (rule 6)).
 *
 * Usage:
 *   E4_TARGET_MODEL=liquid/lfm-3-1.7b:free \
 *   pi -e ./scripts/exp/e4_setmodel_probe.ts --provider openrouter \
 *      --model nvidia/nemotron-3-ultra-550b-a55b:free ...
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const LOG_PATH = process.env.E4_LOG ?? "observations/raw/E4-setmodel.jsonl";
const TARGET_MODEL = process.env.E4_TARGET_MODEL ?? "liquid/lfm-3-1.7b:free";
const TARGET_PROVIDER = process.env.E4_TARGET_PROVIDER ?? "openrouter";
// Which LLM call to call setModel during. 1 = during the very first call.
const SWITCH_AFTER_CALL = Number(process.env.E4_SWITCH_AFTER ?? "1");

let callIndex = 0;
let switchAttempted = false;

function modelName(m: any): string | null {
	if (!m) return null;
	return `${m.provider ?? "?"}/${m.id ?? "?"}`;
}

function log(record: Record<string, unknown>): void {
	try {
		mkdirSync(dirname(LOG_PATH), { recursive: true });
		appendFileSync(LOG_PATH, JSON.stringify({ ts: new Date().toISOString(), ...record }) + "\n");
	} catch (err) {
		console.error(`[e4] could not write log: ${String(err)}`);
	}
}

export default function (pi: any) {
	log({ event: "probe_loaded", target: `${TARGET_PROVIDER}/${TARGET_MODEL}`, switch_after_call: SWITCH_AFTER_CALL });

	pi.on("session_start", async (_event: any, ctx: any) => {
		// Model at session start, per the note that model_select does
		// not fire on session restore.
		log({ event: "session_start", ctx_model: modelName(ctx?.model) });
	});

	pi.on("before_provider_request", async (event: any, ctx: any) => {
		callIndex += 1;
		const payloadModel = event?.payload?.model ?? null;

		log({
			event: "before_provider_request",
			call_index: callIndex,
			// The authoritative answer to "which model is this call using".
			payload_model: payloadModel,
			ctx_model: modelName(ctx?.model),
		});

		if (callIndex === SWITCH_AFTER_CALL && !switchAttempted) {
			switchAttempted = true;
			let found: any = null;
			try {
				found = ctx?.modelRegistry?.find?.(TARGET_PROVIDER, TARGET_MODEL);
			} catch (err) {
				log({ event: "registry_find_threw", error: String(err) });
			}

			if (!found) {
				log({ event: "setmodel_skipped", reason: "model not found in registry", target: `${TARGET_PROVIDER}/${TARGET_MODEL}` });
			} else {
				try {
					const ok = await pi.setModel(found);
					log({
						event: "setmodel_called",
						during_call_index: callIndex,
						target: modelName(found),
						returned: ok,
						ctx_model_immediately_after: modelName(ctx?.model),
					});
				} catch (err) {
					log({ event: "setmodel_threw", error: String(err) });
				}
			}
		}

		// Never modify the payload — see header note and request prefix never edited after the first call (rule 6).
		return undefined;
	});

	pi.on("model_select", async (event: any) => {
		log({
			event: "model_select",
			from: modelName(event?.previousModel),
			to: modelName(event?.model),
			source: event?.source ?? null,
			at_call_index: callIndex,
		});
	});

	pi.on("after_provider_response", async (event: any) => {
		// Fires for 4xx/5xx and for retried attempts too, so this is where a
		// provider 429 and a retry become visible (trace fields provider_error
		// and retry_count).
		log({
			event: "after_provider_response",
			call_index: callIndex,
			status: event?.status ?? null,
			retry_after: event?.headers?.["retry-after"] ?? null,
		});
	});

	pi.on("message_end", async (event: any) => {
		if (event?.message?.role !== "assistant") return;
		log({
			event: "assistant_message_end",
			call_index: callIndex,
			message_model: event?.message?.model ?? null,
			usage: event?.message?.usage ?? null,
		});
		return undefined;
	});

	pi.on("session_shutdown", async () => {
		log({ event: "session_shutdown", total_calls_seen: callIndex });
	});
}
