import { isRecord } from './data';
import type { LinkSocket } from './link';

/** How long a widget waits for the answer of a command. */
export const COMMAND_TIMEOUT_MS = 60_000;

/** The answer of the adapter, or why there is none. `error` is a key of ERRORS or the adapter's text. */
export type Answer = { ok: true; data: Record<string, unknown> } | { ok: false; error: string };

/** Texts of the adapter and own codes, with the key of their translation. */
const ERRORS = new Map<string, string>(
    Object.entries({
        timeout: 'error_timeout',
        'no answer': 'error_answer',
        permissionError: 'error_permission',
        'not logged in to Cookidoo': 'error_login',
        'this area is switched off in the instance settings': 'error_area',
        'too many commands waiting': 'error_busy',
        'not found': 'error_notFound',
        'recipe is not on the shopping list': 'error_notFound',
    }),
);

/**
 * The translation key of a known error.
 *
 * @param error `error` of an Answer
 * @returns The key, or undefined for a text that is shown as it is
 */
export function errorKey(error: string): string | undefined {
    return ERRORS.get(error);
}

/**
 * Runs a command of the cookidoo adapter once. The socket has no timeout for messages, so this one stops
 * waiting; the command may still be carried out then, and is never repeated.
 *
 * @param socket vis-2 socket
 * @param instance e.g. `cookidoo.0`
 * @param command Name of the command
 * @param message Its values
 * @returns The checked answer; never rejects
 */
export function runCommand(socket: LinkSocket, instance: string, command: string, message: object): Promise<Answer> {
    return new Promise(resolve => {
        const timer = window.setTimeout(() => resolve({ ok: false, error: 'timeout' }), COMMAND_TIMEOUT_MS);
        const finish = (answer: Answer): void => {
            window.clearTimeout(timer);
            resolve(answer);
        };
        socket.sendTo(instance, command, message).then(
            data => {
                if (isRecord(data) && data.ok === true) {
                    finish({ ok: true, data });
                } else {
                    // Without the right "sendto" the web server answers with the bare text "permissionError".
                    const denied = data === 'permissionError' ? data : '';
                    const error = isRecord(data) && typeof data.error === 'string' ? data.error.slice(0, 300) : denied;
                    finish({ ok: false, error: error || 'no answer' });
                }
            },
            (error: unknown) => finish({ ok: false, error: String(error).slice(0, 300) }),
        );
    });
}
