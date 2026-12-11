import fs from 'fs';
import os from 'os';
import path from 'path';
import {
    extractProblemMetadata,
    findProbFile,
    getCandidateProbDirs,
    getDefaultProbSaveLocation,
    getLegacyProbFileName,
    getPortableProbFileName,
    getStoredSrcPath,
    getTargetSrcPathForLanguage,
    hydrateLoadedProblem,
    prepareProblemForSave,
    resolveCodeSavePath,
    resolveProbDirTemplate,
} from '../utils/probPath';
import { Problem } from '../types';

const makeSampleProblem = (overrides: Partial<Problem> = {}): Problem => ({
    name: 'A. Some PS',
    url: 'https://codeforces.com/contest/1878/problem/A',
    interactive: false,
    memoryLimit: 256,
    timeLimit: 1000,
    group: 'Codeforces - Codeforces Round 900 (Div. 3)',
    tests: [{ id: 1, input: '1\n', output: '1\n' }],
    srcPath: '/tmp/root/A_Some_PS.c',
    ...overrides,
});

describe('probPath portable .prob resolution', () => {
    let tempRoot: string;

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cph-probpath-'));
    });

    afterEach(() => {
        fs.rmSync(tempRoot, { recursive: true, force: true });
    });

    test('uses path-independent portable .prob filename', () => {
        const p1 = getPortableProbFileName('/a/b/A_Some_PS.c');
        const p2 = getPortableProbFileName('/x/y/z/A_Some_PS.c');
        expect(p1).toBe('.A_Some_PS.c.prob');
        expect(p1).toBe(p2);
    });

    test('stored srcPath in .prob file is never absolute', () => {
        const rootSrc = path.join(tempRoot, 'A_Some_PS.c');
        const rootProb = path.join(tempRoot, '.cph', '.A_Some_PS.c.prob');

        const original = makeSampleProblem({ srcPath: rootSrc });
        const toSave = prepareProblemForSave(original, rootSrc, rootProb);

        expect(path.isAbsolute(toSave.srcPath)).toBe(false);
        expect(toSave.srcPath).toBe('A_Some_PS.c');
        // Does not mutate caller's in-memory object
        expect(original.srcPath).toBe(rootSrc);
    });

    test('stored srcPath and url for local problems are non-absolute', () => {
        const src = path.join(tempRoot, 'sub', 'A_Some_PS.c');
        const prob = path.join(tempRoot, '.cph', '.A_Some_PS.c.prob');

        const original = makeSampleProblem({
            srcPath: src,
            url: src,
            local: true,
        });
        const toSave = prepareProblemForSave(original, src, prob);

        expect(path.isAbsolute(toSave.srcPath)).toBe(false);
        expect(toSave.srcPath).toBe('sub/A_Some_PS.c');
        expect(path.isAbsolute(toSave.url)).toBe(false);
        expect(toSave.url).toBe('sub/A_Some_PS.c');
    });

    test('moving code file and .cph folder to another subfolder keeps extension working', () => {
        const origSrc = path.join(tempRoot, 'A_Some_PS.c');
        const origProb = getDefaultProbSaveLocation(origSrc, '');
        fs.mkdirSync(path.dirname(origProb), { recursive: true });
        fs.writeFileSync(origSrc, 'int main() {}');

        const saved = prepareProblemForSave(
            makeSampleProblem({ srcPath: origSrc }),
            origSrc,
            origProb,
        );
        fs.writeFileSync(origProb, JSON.stringify(saved));

        // Move both file and .cph folder to root/some_other_folder
        const movedDir = path.join(tempRoot, 'some_other_folder');
        const movedSrc = path.join(movedDir, 'A_Some_PS.c');
        const movedCphDir = path.join(movedDir, '.cph');
        fs.mkdirSync(movedCphDir, { recursive: true });
        fs.renameSync(origSrc, movedSrc);
        fs.renameSync(
            origProb,
            path.join(movedCphDir, path.basename(origProb)),
        );

        const found = findProbFile(movedSrc, '', tempRoot);
        expect(found).toBe(path.join(movedCphDir, '.A_Some_PS.c.prob'));

        const loaded: Problem = JSON.parse(fs.readFileSync(found!, 'utf8'));
        expect(loaded.srcPath).toBe('A_Some_PS.c');

        const hydrated = hydrateLoadedProblem(loaded, movedSrc);
        expect(hydrated.srcPath).toBe(movedSrc);
    });

    test('moving legacy hashed .prob file to another folder still resolves', () => {
        const origSrc = path.join(tempRoot, 'A_Some_PS.c');
        const legacyName = getLegacyProbFileName(origSrc);

        const movedDir = path.join(tempRoot, 'some_other_folder');
        const movedSrc = path.join(movedDir, 'A_Some_PS.c');
        const movedCphDir = path.join(movedDir, '.cph');
        fs.mkdirSync(movedCphDir, { recursive: true });
        const movedLegacyProb = path.join(movedCphDir, legacyName);
        fs.writeFileSync(
            movedLegacyProb,
            JSON.stringify(makeSampleProblem({ srcPath: origSrc })),
        );

        const found = findProbFile(movedSrc, '', tempRoot);
        expect(found).toBe(movedLegacyProb);
    });

    test('detects .prob file in code folder first, then falls back to project root .cph', () => {
        const subDir = path.join(tempRoot, 'some_other_folder');
        const subSrc = path.join(subDir, 'A_Some_PS.c');
        const subCph = path.join(subDir, '.cph');
        const rootCph = path.join(tempRoot, '.cph');
        fs.mkdirSync(subDir, { recursive: true });
        fs.mkdirSync(rootCph, { recursive: true });

        const rootProb = path.join(rootCph, '.A_Some_PS.c.prob');
        fs.writeFileSync(
            rootProb,
            JSON.stringify(makeSampleProblem({ name: 'From Root' })),
        );

        // Only root/.cph has the .prob -> should detect from root/.cph
        expect(findProbFile(subSrc, '', tempRoot)).toBe(rootProb);

        // Now add some_other_folder/.cph -> code folder takes priority over root
        fs.mkdirSync(subCph, { recursive: true });
        const subProb = path.join(subCph, '.A_Some_PS.c.prob');
        fs.writeFileSync(
            subProb,
            JSON.stringify(makeSampleProblem({ name: 'From Subfolder' })),
        );

        expect(findProbFile(subSrc, '', tempRoot)).toBe(subProb);

        const dirs = getCandidateProbDirs(subSrc, '', tempRoot);
        expect(dirs[0]).toBe(path.resolve(subCph));
        expect(dirs[1]).toBe(path.resolve(rootCph));
    });

    test('getStoredSrcPath falls back to basename when probPath is outside source tree', () => {
        const src = path.join(tempRoot, 'proj', 'A.c');
        const externalProb = path.join(tempRoot, 'other', '.A.c.prob');
        expect(getStoredSrcPath(src, externalProb)).toBe('A.c');
    });
});

describe('save location template resolution', () => {
    const workspaceRoot = path.resolve('/workspace/root');
    const cfProblem = makeSampleProblem({
        name: 'A. How Much Does Daytona Cost?',
        url: 'https://codeforces.com/contest/1878/problem/A',
        group: 'Codeforces - Codeforces Round 900 (Div. 3)',
    });

    test('extracts metadata from Codeforces, AtCoder, CSES, and Kattis URLs', () => {
        expect(extractProblemMetadata(cfProblem)).toMatchObject({
            judge: 'codeforces',
            contestId: '1878',
            problemId: 'A',
            group: 'Codeforces Round 900 (Div. 3)',
        });

        expect(
            extractProblemMetadata({
                name: 'A. Example',
                url: 'https://codeforces.com/contest/1138/problem/A',
                group: 'Codeforces - Codeforces Round 1138 (Div 3)',
            }),
        ).toMatchObject({
            judge: 'codeforces',
            contestId: '1138',
            problemId: 'A',
            group: 'Codeforces Round 1138 (Div 3)',
        });

        expect(
            extractProblemMetadata({
                name: 'A - First ABC',
                url: 'https://atcoder.jp/contests/abc311/tasks/abc311_a',
                group: 'AtCoder - AtCoder Beginner Contest 311',
            }),
        ).toMatchObject({
            judge: 'atcoder',
            contestId: 'abc311',
            problemId: 'a',
            group: 'AtCoder Beginner Contest 311',
        });

        expect(
            extractProblemMetadata({
                name: 'Weird Algorithm',
                url: 'https://cses.fi/problemset/task/1068',
                group: 'CSES - CSES Problem Set',
            }),
        ).toMatchObject({
            judge: 'cses',
            contestId: 'problemset',
            problemId: '1068',
            group: 'CSES Problem Set',
        });
    });

    test('resolves directory templates and file templates for code files', () => {
        expect(
            resolveCodeSavePath(
                '',
                workspaceRoot,
                cfProblem,
                'A_Daytona.c',
                'c',
            ),
        ).toBe(path.join(workspaceRoot, 'A_Daytona.c'));

        expect(
            resolveCodeSavePath(
                '{contest_id}',
                workspaceRoot,
                cfProblem,
                'A_Daytona.c',
                'c',
            ),
        ).toBe(path.join(workspaceRoot, '1878', 'A_Daytona.c'));

        expect(
            resolveCodeSavePath(
                '{contest_id}/code.{ext}',
                workspaceRoot,
                cfProblem,
                'A_Daytona.c',
                'c',
            ),
        ).toBe(path.join(workspaceRoot, '1878', 'code.c'));

        expect(
            resolveCodeSavePath(
                '{root}/{judge}/{contest_id}/{problem_id}.{ext}',
                workspaceRoot,
                cfProblem,
                'A_Daytona.c',
                'c',
            ),
        ).toBe(path.join(workspaceRoot, 'codeforces', '1878', 'A.c'));
    });

    test('resolves custom .prob folder templates relative to code dir or root', () => {
        const srcPath = path.join(workspaceRoot, '1878', 'code.c');

        expect(
            resolveProbDirTemplate('', srcPath, workspaceRoot, cfProblem),
        ).toBeNull();

        expect(
            resolveProbDirTemplate('.cph', srcPath, workspaceRoot, cfProblem),
        ).toBe(path.join(workspaceRoot, '1878', '.cph'));

        expect(
            resolveProbDirTemplate(
                '{root}/{contest_id}/.cph',
                srcPath,
                workspaceRoot,
                cfProblem,
            ),
        ).toBe(path.join(workspaceRoot, '1878', '.cph'));

        expect(
            resolveProbDirTemplate(
                '{root}/.cph',
                srcPath,
                workspaceRoot,
                cfProblem,
            ),
        ).toBe(path.join(workspaceRoot, '.cph'));

        expect(
            getDefaultProbSaveLocation(
                srcPath,
                '',
                workspaceRoot,
                '.prob_meta',
                cfProblem,
            ),
        ).toBe(path.join(workspaceRoot, '1878', '.prob_meta', '.code.c.prob'));
    });

    test('computes target source path when changing problem language', () => {
        const cSrc = path.join(workspaceRoot, '1878', 'A_Some_PS.c');
        expect(getTargetSrcPathForLanguage(cSrc, 'cpp')).toBe(
            path.join(workspaceRoot, '1878', 'A_Some_PS.cpp'),
        );
        expect(getTargetSrcPathForLanguage(cSrc, 'py')).toBe(
            path.join(workspaceRoot, '1878', 'A_Some_PS.py'),
        );
        expect(getTargetSrcPathForLanguage(cSrc, 'java')).toBe(
            path.join(workspaceRoot, '1878', 'A_Some_PS.java'),
        );
    });
});
