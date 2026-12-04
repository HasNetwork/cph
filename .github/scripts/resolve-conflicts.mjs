#!/usr/bin/env node
/**
 * Automated merge conflict resolver for syncing upstream `agrawal-d/cph` into
 * this fork. Uses an available AI provider (Gemini, OpenAI, Anthropic, or
 * GitHub Models via GITHUB_TOKEN) to resolve git merge conflicts while
 * preserving both upstream improvements and this fork's custom features.
 */

import { execFileSync, execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const FORK_CONTEXT = `This repository is a customized fork of agrawal-d/cph (Competitive Programming Helper VS Code extension).
When resolving merge conflicts between OURS (HEAD, this fork) and THEIRS (upstream agrawal-d/cph), you MUST preserve ALL upstream bugfixes/features AND ALL of this fork's custom features:
1. Displaying compilation errors (in the Judge webview via 'compilation-error' message from compiler.ts) and runtime errors (in CaseView.tsx via getRuntimeErrorInfo with signal/exit-code summaries and stderr details).
2. Portable, non-absolute .prob file paths (src/utils/probPath.ts, portable .<filename>.prob naming, legacy hash fallback, relative srcPath stored on disk and hydrated in memory).
3. Detecting .prob files first in the code file's .cph folder, then any configured probSaveLocation, then the workspace/project root's .cph folder.
4. Configurable save location templates (cph.general.problemSaveLocation and cph.general.probSaveLocation in package.json, package.nls.json, preferences.ts, companion.ts, parser.ts, probPath.ts).
5. The upstream sync and release workflow (.github/workflows/sync-upstream.yml and .github/scripts/resolve-conflicts.mjs).
6. The fork versioning scheme <main cph build>-hasnet (e.g. 2077.0.0-hasnet) in package.json and package-lock.json.`;

function git(args, options = {}) {
    return execFileSync('git', args, {
        encoding: 'utf8',
        maxBuffer: 50 * 1024 * 1024,
        ...options,
    });
}

function getConflictedFiles() {
    const out = git(['diff', '--name-only', '--diff-filter=U']).trim();
    if (!out) return [];
    return out.split('\n').filter(Boolean);
}

function isBinaryFile(filePath) {
    try {
        const buf = fs.readFileSync(filePath);
        const sample = buf.subarray(0, Math.min(buf.length, 8000));
        return sample.includes(0);
    } catch {
        return false;
    }
}

function hasConflictMarkers(content) {
    return /^(<{7}|={7}|>{7})(\s|$)/m.test(content);
}

function stripMarkdownFences(text) {
    const trimmed = text.trim();
    const fenceMatch = trimmed.match(/^```[^\n]*\n([\s\S]*?)\n```$/);
    if (fenceMatch) {
        return fenceMatch[1] + '\n';
    }
    return text;
}

async function callGemini(systemPrompt, userPrompt) {
    const apiKey = process.env.GEMINI_API_KEY;
    const model = process.env.CONFLICT_RESOLVER_MODEL || 'gemini-2.5-flash';
    const encodedModel = encodeURIComponent(model);
    const encodedKey = encodeURIComponent(apiKey);
    const base = 'https://generativelanguage.googleapis.com/v1beta/models';
    const url = `${base}/${encodedModel}:generateContent?key=${encodedKey}`;
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig: { temperature: 0 },
        }),
    });
    if (!res.ok) {
        throw new Error(`Gemini API ${res.status}: ${await res.text()}`);
    }
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || '')
        .join('');
    if (!text) {
        throw new Error('Gemini API returned empty content');
    }
    return text;
}

async function callOpenAICompatible(
    endpoint,
    apiKey,
    model,
    systemPrompt,
    userPrompt,
) {
    const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
            model,
            temperature: 0,
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt },
            ],
        }),
    });
    if (!res.ok) {
        throw new Error(`API ${endpoint} ${res.status}: ${await res.text()}`);
    }
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (!text) {
        throw new Error(`API ${endpoint} returned empty content`);
    }
    return text;
}

async function callAnthropic(systemPrompt, userPrompt) {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    const model =
        process.env.CONFLICT_RESOLVER_MODEL || 'claude-sonnet-4-20250514';
    const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
            model,
            max_tokens: 16384,
            temperature: 0,
            system: systemPrompt,
            messages: [{ role: 'user', content: userPrompt }],
        }),
    });
    if (!res.ok) {
        throw new Error(`Anthropic API ${res.status}: ${await res.text()}`);
    }
    const data = await res.json();
    const text = data?.content?.map((c) => c.text || '').join('');
    if (!text) {
        throw new Error('Anthropic API returned empty content');
    }
    return text;
}

async function askAI(systemPrompt, userPrompt) {
    const errors = [];

    if (process.env.GEMINI_API_KEY) {
        try {
            return await callGemini(systemPrompt, userPrompt);
        } catch (err) {
            errors.push(`Gemini: ${err.message}`);
        }
    }

    if (process.env.OPENAI_API_KEY) {
        try {
            const model = process.env.CONFLICT_RESOLVER_MODEL || 'gpt-4.1';
            return await callOpenAICompatible(
                'https://api.openai.com/v1/chat/completions',
                process.env.OPENAI_API_KEY,
                model,
                systemPrompt,
                userPrompt,
            );
        } catch (err) {
            errors.push(`OpenAI: ${err.message}`);
        }
    }

    if (process.env.ANTHROPIC_API_KEY) {
        try {
            return await callAnthropic(systemPrompt, userPrompt);
        } catch (err) {
            errors.push(`Anthropic: ${err.message}`);
        }
    }

    if (process.env.GITHUB_TOKEN) {
        const models = process.env.CONFLICT_RESOLVER_MODEL
            ? [process.env.CONFLICT_RESOLVER_MODEL]
            : ['openai/gpt-4.1', 'openai/gpt-4o'];
        for (const model of models) {
            try {
                return await callOpenAICompatible(
                    'https://models.github.ai/inference/chat/completions',
                    process.env.GITHUB_TOKEN,
                    model,
                    systemPrompt,
                    userPrompt,
                );
            } catch (err) {
                errors.push(`GitHub Models (${model}): ${err.message}`);
            }
        }
    }

    const joined = errors.join('\n');
    throw new Error(
        `No AI provider succeeded for conflict resolution:\n${joined}`,
    );
}

async function resolveFileConflict(filePath) {
    console.log(`Resolving conflict in ${filePath}...`);

    const statusLine = git(['status', '--porcelain', '--', filePath]).trim();
    const statusCode = statusLine.slice(0, 2);

    // Handle delete/modify conflicts cleanly
    if (statusCode === 'UD') {
        // Modified by us, deleted by upstream -> keep our version
        console.log(
            `  Keeping fork-modified file deleted upstream: ${filePath}`,
        );
        git(['add', filePath]);
        return;
    }
    if (statusCode === 'DU') {
        // Deleted by us, modified by upstream -> take upstream version
        console.log(`  Accepting upstream version for ${filePath}`);
        git(['checkout', '--theirs', '--', filePath]);
        git(['add', filePath]);
        return;
    }
    if (statusCode === 'DD') {
        git(['rm', '-f', filePath]);
        return;
    }

    if (isBinaryFile(filePath)) {
        console.log(
            `  Binary file conflict in ${filePath}: keeping upstream version`,
        );
        git(['checkout', '--theirs', '--', filePath]);
        git(['add', filePath]);
        return;
    }

    const content = fs.readFileSync(filePath, 'utf8');
    if (!hasConflictMarkers(content)) {
        git(['add', filePath]);
        return;
    }

    const systemPrompt = `${FORK_CONTEXT}

You are resolving a git merge conflict in a single file.
Rules:
- Return ONLY the complete, final resolved file contents.
- Do NOT wrap the output in markdown fences or add explanations before/after the file.
- Remove ALL git conflict markers (<<<<<<<, =======, >>>>>>>).
- Preserve formatting, imports, types, and syntax validity.`;

    const userPrompt = `File path: ${filePath}

Resolve all git merge conflicts in the following file contents:

${content}`;

    const rawResponse = await askAI(systemPrompt, userPrompt);
    const resolved = stripMarkdownFences(rawResponse);

    if (hasConflictMarkers(resolved)) {
        throw new Error(
            `AI output for ${filePath} still contains conflict markers`,
        );
    }

    if (path.extname(filePath) === '.json') {
        JSON.parse(resolved);
    }

    fs.writeFileSync(filePath, resolved, 'utf8');
    git(['add', filePath]);
    console.log(`  Resolved and staged ${filePath}`);
}

async function fixBuildErrors(errorLogPath, changedFiles) {
    const errorLog = fs.readFileSync(errorLogPath, 'utf8').slice(0, 20000);
    const count = changedFiles.length;
    console.log(
        `Attempting AI fix for post-merge errors across ${count} file(s)...`,
    );

    const filesPayload = changedFiles
        .filter((f) => fs.existsSync(f) && !isBinaryFile(f))
        .map((f) => ({
            path: f,
            content: fs.readFileSync(f, 'utf8'),
        }));

    if (filesPayload.length === 0) {
        throw new Error('No candidate files available to fix');
    }

    const systemPrompt = `${FORK_CONTEXT}

After merging upstream changes, TypeScript compilation or tests failed.
Return a JSON object mapping relative file paths (only files that need changes) to their complete updated file contents:
{"path/to/file.ts": "<full file content>"}
Return ONLY valid JSON with no markdown fences or extra commentary.`;

    const filesText = filesPayload
        .map((f) => `=== FILE: ${f.path} ===\n${f.content}`)
        .join('\n\n');
    const userPrompt = `Verification error output:
${errorLog}

Candidate files:
${filesText}`;

    const rawResponse = await askAI(systemPrompt, userPrompt);
    const parsed = JSON.parse(stripMarkdownFences(rawResponse).trim());

    for (const [filePath, newContent] of Object.entries(parsed)) {
        if (typeof newContent !== 'string') continue;
        const normalized = path.normalize(filePath);
        if (normalized.startsWith('..') || path.isAbsolute(normalized)) {
            throw new Error(`Refusing to write outside repo: ${filePath}`);
        }
        fs.writeFileSync(normalized, newContent, 'utf8');
        git(['add', normalized]);
        console.log(`  Updated ${normalized}`);
    }
}

async function main() {
    const fixIdx = process.argv.indexOf('--fix-errors');
    if (fixIdx !== -1) {
        const errorLogPath = process.argv[fixIdx + 1];
        const filesArg = process.argv.slice(fixIdx + 2);
        if (!errorLogPath || !fs.existsSync(errorLogPath)) {
            throw new Error('Missing error log path for --fix-errors');
        }
        await fixBuildErrors(errorLogPath, filesArg);
        return;
    }

    const conflictedFiles = getConflictedFiles();
    if (conflictedFiles.length === 0) {
        console.log('No merge conflicts detected.');
        return;
    }

    console.log(`Found ${conflictedFiles.length} conflicted file(s):`);
    for (const f of conflictedFiles) {
        console.log(`  - ${f}`);
    }

    let hadLockfileConflict = false;
    const resolvedList = [];

    for (const file of conflictedFiles) {
        if (file === 'package-lock.json') {
            hadLockfileConflict = true;
            continue;
        }
        await resolveFileConflict(file);
        resolvedList.push(file);
    }

    if (hadLockfileConflict) {
        console.log(
            'Regenerating package-lock.json after package.json resolution...',
        );
        git(['checkout', '--theirs', '--', 'package-lock.json']);
        execSync('npm install --package-lock-only', { stdio: 'inherit' });
        git(['add', 'package-lock.json']);
    }

    const remaining = getConflictedFiles();
    if (remaining.length > 0) {
        throw new Error(`Unresolved conflicts remain: ${remaining.join(', ')}`);
    }

    const recordFile = process.env.RESOLVED_FILES_LIST;
    if (recordFile) {
        fs.writeFileSync(recordFile, resolvedList.join('\n'), 'utf8');
    }

    console.log('All conflicts resolved successfully.');
}

main().catch((err) => {
    console.error('Conflict resolution failed:', err);
    process.exit(1);
});
