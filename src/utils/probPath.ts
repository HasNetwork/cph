import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Problem } from '../types';
import { toPascalCase } from '../utilsPure';

const LEGACY_HASH_REGEX = /^[0-9a-f]{32}$/i;

/**
 * Returns the path-independent `.prob` filename for a source file.
 * Because it depends only on the source basename, moving both the source file
 * and its `.cph` directory to another location preserves the association.
 */
export const getPortableProbFileName = (srcPath: string): string => {
    const srcFileName = path.basename(srcPath);
    return `.${srcFileName}.prob`;
};

/**
 * Returns the legacy `.prob` filename format that hashed the full `srcPath`.
 * Retained for backwards compatibility when locating previously created files.
 */
export const getLegacyProbFileName = (srcPath: string): string => {
    const srcFileName = path.basename(srcPath);
    const hash = crypto.createHash('md5').update(srcPath).digest('hex');
    return `.${srcFileName}_${hash}.prob`;
};

export type ProblemMetadata = {
    contestId: string;
    problemId: string;
    judge: string;
    group: string;
    name: string;
};

const sanitizePathSegment = (value: string): string => {
    return Array.from(value.trim())
        .map((ch) => (ch.charCodeAt(0) < 32 ? '_' : ch))
        .join('')
        .replace(/[<>:"/\\|?*]+/g, '_')
        .replace(/\.{2,}/g, '_')
        .replace(/^_+|_+$/g, '');
};

/**
 * Extracts normalized metadata (contestId, problemId, judge, group, name) from
 * a Competitive Companion problem payload for use in save path templates.
 */
export const extractProblemMetadata = (
    problem: Pick<Problem, 'name' | 'url' | 'group'>,
): ProblemMetadata => {
    let judge = '';
    let contestId = '';
    let problemId = '';

    try {
        const parsed = new URL(problem.url);
        const hostname = parsed.hostname.toLowerCase();
        const pathname = parsed.pathname;

        if (hostname.endsWith('codeforces.com')) {
            judge = 'codeforces';
            const match =
                pathname.match(/\/(?:contest|gym)\/(\w+)\/problem\/(\w+)/i) ||
                pathname.match(
                    /\/problemset\/(?:problem|gymProblem)\/(\w+)\/(\w+)/i,
                ) ||
                pathname.match(
                    /\/problemsets\/acmsguru\/problem\/(\w+)\/(\w+)/i,
                );
            if (match) {
                contestId = match[1];
                problemId = match[2];
            }
        } else if (hostname === 'atcoder.jp') {
            judge = 'atcoder';
            const match = pathname.match(
                /\/contests\/([^/]+)\/tasks\/([^/]+)/i,
            );
            if (match) {
                contestId = match[1];
                const taskParts = match[2].split('_');
                problemId =
                    taskParts.length > 1
                        ? taskParts[taskParts.length - 1]
                        : match[2];
            }
        } else if (hostname.includes('luogu.com.cn')) {
            judge = 'luogu';
            const match = pathname.match(/\/problem\/(\w+)/i);
            if (match) {
                problemId = match[1];
            }
            const contestMatch = pathname.match(/\/contest\/(\w+)/i);
            contestId = contestMatch ? contestMatch[1] : 'luogu';
        } else if (hostname.endsWith('cses.fi')) {
            judge = 'cses';
            const match = pathname.match(/\/problemset\/task\/(\w+)/i);
            contestId = 'problemset';
            if (match) {
                problemId = match[1];
            }
        } else if (hostname.endsWith('codechef.com')) {
            judge = 'codechef';
            const contestMatch = pathname.match(
                /\/([^/]+)\/problems\/([^/]+)/i,
            );
            const practiceMatch = pathname.match(/\/problems\/([^/]+)/i);
            if (contestMatch) {
                contestId = contestMatch[1];
                problemId = contestMatch[2];
            } else if (practiceMatch) {
                contestId = 'practice';
                problemId = practiceMatch[1];
            }
        } else if (hostname === 'open.kattis.com') {
            judge = 'kattis';
            const contestMatch = pathname.match(
                /\/contests\/([^/]+)\/problems\/([^/]+)/i,
            );
            const problemMatch = pathname.match(/\/problems\/([^/]+)/i);
            if (contestMatch) {
                contestId = contestMatch[1];
                problemId = contestMatch[2];
            } else if (problemMatch) {
                contestId = 'kattis';
                problemId = problemMatch[1];
            }
        } else if (hostname.endsWith('leetcode.com')) {
            judge = 'leetcode';
            const contestMatch = pathname.match(
                /\/contest\/([^/]+)\/problems\/([^/]+)/i,
            );
            const problemMatch = pathname.match(/\/problems\/([^/]+)/i);
            if (contestMatch) {
                contestId = contestMatch[1];
                problemId = contestMatch[2];
            } else if (problemMatch) {
                contestId = 'leetcode';
                problemId = problemMatch[1];
            }
        } else {
            const hostParts = hostname.replace(/^www\./, '').split('.');
            judge = hostParts[0] || 'judge';
            const contestMatch = pathname.match(/\/contests?\/([^/]+)/i);
            if (contestMatch) {
                contestId = contestMatch[1];
            }
            const segments = pathname.split('/').filter(Boolean);
            if (segments.length > 0) {
                problemId = segments[segments.length - 1];
            }
        }
    } catch {
        judge = 'local';
    }

    const groupStr = problem.group || '';
    if (!contestId) {
        const groupParts = groupStr.split(' - ');
        contestId =
            groupParts.length > 1
                ? groupParts.slice(1).join('_')
                : groupStr || judge || 'contest';
    }

    if (!problemId) {
        const firstToken = (problem.name || '').trim().split(/[\s.-]+/)[0];
        problemId = firstToken || 'problem';
    }

    return {
        contestId: sanitizePathSegment(contestId) || 'contest',
        problemId: sanitizePathSegment(problemId) || 'problem',
        judge: sanitizePathSegment(judge) || 'judge',
        group: sanitizePathSegment(groupStr) || 'group',
        name: sanitizePathSegment(problem.name || '') || 'problem',
    };
};

const formatDateYMD = (date = new Date()): string => {
    const pad2 = (v: number) => v.toString().padStart(2, '0');
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(
        date.getDate(),
    )}`;
};

/**
 * Resolves a user-configured save path template (e.g. `{contest_id}` or
 * `{contest_id}/code.{ext}` or `{judge}/{contest_id}/{filename}`) into an
 * absolute source file path.
 */
export const resolveCodeSavePath = (
    template: string,
    workspaceRoot: string,
    problem: Pick<Problem, 'name' | 'url' | 'group'>,
    defaultFileName: string,
    ext: string,
    now = new Date(),
): string => {
    const trimmed = (template || '').trim();
    if (trimmed === '') {
        return path.join(workspaceRoot, defaultFileName);
    }

    const meta = extractProblemMetadata(problem);
    const basename = path.parse(defaultFileName).name;
    const date = formatDateYMD(now);

    const replacements: Record<string, string> = {
        '{root}': workspaceRoot,
        '${workspaceFolder}': workspaceRoot,
        '{contest_id}': meta.contestId,
        '{contestId}': meta.contestId,
        '{problem_id}': meta.problemId,
        '{problemId}': meta.problemId,
        '{judge}': meta.judge,
        '{group}': meta.group,
        '{name}': meta.name,
        '{filename}': defaultFileName,
        '{basename}': basename,
        '{ext}': ext,
        '{date}': date,
    };

    let resolved = trimmed;
    for (const [token, value] of Object.entries(replacements)) {
        resolved = resolved.split(token).join(value);
    }

    const normalized = path.normalize(resolved);
    const fullPath = path.isAbsolute(normalized)
        ? normalized
        : path.resolve(workspaceRoot, normalized);

    const templateSpecifiesFile =
        trimmed.includes('{filename}') ||
        trimmed.includes(`.{ext}`) ||
        (path.extname(fullPath).toLowerCase() === `.${ext.toLowerCase()}` &&
            !trimmed.endsWith('/') &&
            !trimmed.endsWith('\\'));

    if (templateSpecifiesFile) {
        return fullPath;
    }

    return path.join(fullPath, defaultFileName);
};

/**
 * Resolves an optional `.prob` directory template (e.g. `{root}/.cph`,
 * `{code_dir}/.cph`, `.prob`, or `{root}/{contest_id}/.cph`).
 * Returns `null` when empty or when required placeholders cannot be resolved.
 */
export const resolveProbDirTemplate = (
    template: string,
    srcPath: string,
    workspaceRoot?: string,
    problem?: Pick<Problem, 'name' | 'url' | 'group'>,
    now = new Date(),
): string | null => {
    const trimmed = (template || '').trim();
    if (trimmed === '') {
        return null;
    }

    const srcDir = path.dirname(srcPath);
    const rootDir =
        workspaceRoot && workspaceRoot.trim() !== '' ? workspaceRoot : srcDir;

    const replacements: Record<string, string> = {
        '{root}': rootDir,
        '${workspaceFolder}': rootDir,
        '{code_dir}': srcDir,
        '${fileDirname}': srcDir,
        '{date}': formatDateYMD(now),
    };

    if (problem) {
        const meta = extractProblemMetadata(problem);
        replacements['{contest_id}'] = meta.contestId;
        replacements['{contestId}'] = meta.contestId;
        replacements['{problem_id}'] = meta.problemId;
        replacements['{problemId}'] = meta.problemId;
        replacements['{judge}'] = meta.judge;
        replacements['{group}'] = meta.group;
        replacements['{name}'] = meta.name;
    }

    let resolved = trimmed;
    for (const [token, value] of Object.entries(replacements)) {
        resolved = resolved.split(token).join(value);
    }

    if (/\{[^}]+\}/.test(resolved)) {
        return null;
    }

    return path.isAbsolute(resolved)
        ? path.normalize(resolved)
        : path.resolve(srcDir, resolved);
};

/**
 * Returns candidate directories to search for an existing `.prob` file in
 * priority order:
 * 1. The `.cph` directory next to the source file
 * 2. Custom `probSaveLocation` template (if configured and resolvable)
 * 3. The `.cph` directory at the project/workspace root
 * 4. The configured `saveLocation` preference (if set)
 */
export const getCandidateProbDirs = (
    srcPath: string,
    savePreference: string,
    workspaceRoot?: string,
    probSaveLocationTemplate = '',
): string[] => {
    const dirs: string[] = [];
    const seen = new Set<string>();

    const addDir = (dir: string | undefined | null) => {
        if (!dir || dir.trim() === '') {
            return;
        }
        const resolved = path.resolve(dir);
        const key =
            process.platform === 'win32' ? resolved.toLowerCase() : resolved;
        if (!seen.has(key)) {
            seen.add(key);
            dirs.push(resolved);
        }
    };

    const srcFolder = path.dirname(srcPath);
    addDir(path.join(srcFolder, '.cph'));

    const customProbDir = resolveProbDirTemplate(
        probSaveLocationTemplate,
        srcPath,
        workspaceRoot,
    );
    addDir(customProbDir);

    if (workspaceRoot && workspaceRoot.trim() !== '') {
        addDir(path.join(workspaceRoot, '.cph'));
    }

    if (savePreference && savePreference.trim() !== '') {
        addDir(savePreference);
    }

    return dirs;
};

/**
 * Searches a single directory for a `.prob` file corresponding to `srcPath`.
 * Checks the portable name first, then exact legacy hash, then any legacy
 * hashed `.prob` file for the same basename (e.g. after moving files).
 */
export const findProbFileInDir = (
    dir: string,
    srcPath: string,
): string | null => {
    if (!fs.existsSync(dir)) {
        return null;
    }

    const portablePath = path.join(dir, getPortableProbFileName(srcPath));
    if (fs.existsSync(portablePath)) {
        return portablePath;
    }

    const legacyExactPath = path.join(dir, getLegacyProbFileName(srcPath));
    if (fs.existsSync(legacyExactPath)) {
        return legacyExactPath;
    }

    const srcFileName = path.basename(srcPath);
    const prefix = `.${srcFileName}_`;
    const suffix = '.prob';

    try {
        const entries = fs.readdirSync(dir);
        const legacyMatches = entries.filter((entry) => {
            if (!entry.startsWith(prefix) || !entry.endsWith(suffix)) {
                return false;
            }
            const hashPart = entry.slice(
                prefix.length,
                entry.length - suffix.length,
            );
            return LEGACY_HASH_REGEX.test(hashPart);
        });

        if (legacyMatches.length > 0) {
            legacyMatches.sort();
            return path.join(dir, legacyMatches[0]);
        }
    } catch {
        return null;
    }

    return null;
};

/**
 * Finds an existing `.prob` file for `srcPath` by searching the source file's
 * `.cph` folder first, then any configured `probSaveLocation`, then the
 * workspace root's `.cph` folder, then any configured custom save location.
 */
export const findProbFile = (
    srcPath: string,
    savePreference: string,
    workspaceRoot?: string,
    probSaveLocationTemplate = '',
): string | null => {
    const candidateDirs = getCandidateProbDirs(
        srcPath,
        savePreference,
        workspaceRoot,
        probSaveLocationTemplate,
    );
    for (const dir of candidateDirs) {
        const found = findProbFileInDir(dir, srcPath);
        if (found) {
            return found;
        }
    }
    return null;
};

/**
 * Returns the default path where a newly created `.prob` file should be saved.
 */
export const getDefaultProbSaveLocation = (
    srcPath: string,
    savePreference: string,
    workspaceRoot?: string,
    probSaveLocationTemplate = '',
    problem?: Pick<Problem, 'name' | 'url' | 'group'>,
): string => {
    const baseProbName = getPortableProbFileName(srcPath);
    const customProbDir = resolveProbDirTemplate(
        probSaveLocationTemplate,
        srcPath,
        workspaceRoot,
        problem,
    );
    if (customProbDir) {
        return path.join(customProbDir, baseProbName);
    }
    if (savePreference && savePreference !== '') {
        return path.join(savePreference, baseProbName);
    }
    const srcFolder = path.dirname(srcPath);
    return path.join(srcFolder, '.cph', baseProbName);
};

/**
 * Computes a portable, non-absolute `srcPath` to persist inside a `.prob` file.
 * Uses a POSIX-normalized relative path from the directory containing `.cph`
 * (or the source basename if the file lies outside that directory).
 */
export const getStoredSrcPath = (srcPath: string, probPath: string): string => {
    const probDir = path.dirname(probPath);
    const baseDir =
        path.basename(probDir) === '.cph' ? path.dirname(probDir) : probDir;
    const rel = path.relative(baseDir, srcPath);

    if (
        !rel ||
        path.isAbsolute(rel) ||
        rel === '..' ||
        rel.startsWith(`..${path.sep}`)
    ) {
        return path.basename(srcPath);
    }

    return rel.split(path.sep).join('/');
};

/**
 * Prepares a shallow copy of `problem` for persistence to disk with no
 * absolute paths stored in `srcPath` (or `url` for local problems).
 */
export const prepareProblemForSave = (
    problem: Problem,
    srcPath: string,
    probPath: string,
): Problem => {
    const storedSrcPath = getStoredSrcPath(srcPath, probPath);
    const problemToSave: Problem = {
        ...problem,
        srcPath: storedSrcPath,
    };

    if (problemToSave.local && path.isAbsolute(problemToSave.url)) {
        problemToSave.url = storedSrcPath;
    }

    return problemToSave;
};

/**
 * Hydrates a loaded problem object with the active source file's current
 * absolute path for in-memory operations (compile, run, save, submit).
 */
export const hydrateLoadedProblem = (
    problem: Problem,
    srcPath: string,
): Problem => {
    return {
        ...problem,
        srcPath,
    };
};

/**
 * Computes the destination source path when switching a problem to a different
 * language extension. For Java, ensures the basename is a valid Java class
 * identifier without underscores.
 */
export const getTargetSrcPathForLanguage = (
    srcPath: string,
    targetExt: string,
): string => {
    const parsed = path.parse(srcPath);
    let baseName = parsed.name;
    const ext = targetExt.replace(/^\./, '').toLowerCase();

    if (ext === 'java') {
        const isValidJavaClass = /^[A-Za-z$][A-Za-z0-9$]*$/.test(baseName);
        if (!isValidJavaClass) {
            baseName = toPascalCase(baseName.replace(/[^A-Za-z0-9_]+/g, '_'));
        }
        if (!baseName) {
            baseName = 'Main';
        }
    }

    return path.join(parsed.dir, `${baseName}.${ext}`);
};
