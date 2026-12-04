// Pure javascript utilities, that don't use VS Code API.
// They can still use VS Code type definitions.

export const words_in_text = function (text: string, wordRegex: string) {
    const regex = new RegExp(wordRegex, 'gu');
    return text.match(regex);
};

/**
 * Converts a string with underscores to PascalCase.
 * Example: "two_sum" -> "TwoSum", "hello_world_123" -> "HelloWorld123"
 * If the result starts with a digit, prefixes with "Problem" (Java class names can't start with numbers).
 * @param input The input string with underscores.
 * @returns PascalCase string without underscores, valid as a Java class name.
 */
export const toPascalCase = (input: string): string => {
    const result = input
        .split('_')
        .map((word) => {
            if (word.length === 0) return '';
            // Check if the word is all digits - keep as is
            if (/^\d+$/.test(word)) return word;
            return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
        })
        .join('');

    // Java class names cannot start with a number
    if (/^\d/.test(result)) {
        return 'Problem' + result;
    }

    return result;
};

/**
 * Converts a string to an ASCII-safe filename.
 * Non-ASCII characters are replaced with their Unicode code point in hexadecimal format.
 * @param input The input string to convert.
 * @returns An ASCII-safe filename.
 */
export const toAsciiFilename = (input: string): string => {
    return Array.from(input)
        .map((char) => {
            const code = char.charCodeAt(0);
            return code < 128
                ? char
                : `_u${code.toString(16).padStart(4, '0')}`;
        })
        .join('');
};

/** Serializes a value for use as an expression inside an HTML script element. */
export const serializeForInlineScript = (value: unknown): string => {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
        throw new TypeError('Cannot serialize value for an inline script');
    }

    return serialized
        .replace(/&/g, '\\u0026')
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
};

export type RuntimeErrorInfo = {
    isRuntimeError: boolean;
    summary: string;
    details: string;
};

const SIGNAL_DESCRIPTIONS: Record<string, string> = {
    SIGSEGV: 'Segmentation fault',
    SIGFPE: 'Floating point exception / division by zero',
    SIGABRT: 'Aborted',
    SIGBUS: 'Bus error',
    SIGILL: 'Illegal instruction',
    SIGKILL: 'Killed',
    SIGTERM: 'Terminated',
    SIGPIPE: 'Broken pipe',
    SIGSYS: 'Bad system call',
};

const EXIT_CODE_DESCRIPTIONS: Record<number, string> = {
    // Windows NTSTATUS codes (unsigned and signed 32-bit representations)
    3221225477: '0xC0000005: Access violation / Segmentation fault',
    [-1073741819]: '0xC0000005: Access violation / Segmentation fault',
    3221225620: '0xC0000094: Integer division by zero',
    [-1073741676]: '0xC0000094: Integer division by zero',
    3221225725: '0xC00000FD: Stack overflow',
    [-1073741571]: '0xC00000FD: Stack overflow',
    3221226505: '0xC0000409: Stack buffer overrun',
    [-1073740791]: '0xC0000409: Stack buffer overrun',
    3221225501: '0xC000001D: Illegal instruction',
    [-1073741795]: '0xC000001D: Illegal instruction',
    3221226356: '0xC0000374: Heap corruption',
    [-1073740940]: '0xC0000374: Heap corruption',
    // POSIX 128 + signal exit codes
    132: 'SIGILL: Illegal instruction',
    134: 'SIGABRT: Aborted',
    135: 'SIGBUS: Bus error',
    136: 'SIGFPE: Floating point exception / division by zero',
    137: 'SIGKILL: Killed',
    139: 'SIGSEGV: Segmentation fault',
};

/**
 * Classifies a testcase run result and formats a human-readable runtime error
 * summary and details when the process crashed or exited with a non-zero code.
 */
export const getRuntimeErrorInfo = (run: {
    code: number | null;
    signal: string | null;
    stderr: string;
    timeOut: boolean;
}): RuntimeErrorInfo => {
    const details = (run.stderr || '').trim();

    if (run.timeOut) {
        return {
            isRuntimeError: false,
            summary: '',
            details,
        };
    }

    if (run.signal !== null && run.signal !== '') {
        const desc = SIGNAL_DESCRIPTIONS[run.signal];
        const summary = desc ? `${run.signal} (${desc})` : run.signal;
        return {
            isRuntimeError: true,
            summary,
            details,
        };
    }

    if (run.code !== null && run.code !== 0) {
        const desc = EXIT_CODE_DESCRIPTIONS[run.code];
        const summary = desc
            ? `Exit code ${run.code} (${desc})`
            : `Exited with code ${run.code}`;
        return {
            isRuntimeError: true,
            summary,
            details,
        };
    }

    return {
        isRuntimeError: false,
        summary: '',
        details,
    };
};

