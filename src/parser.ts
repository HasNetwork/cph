import path from 'path';
import fs from 'fs';
import * as vscode from 'vscode';
import { Problem } from './types';
import { getProbSaveLocationPref, getSaveLocationPref } from './preferences';
import {
    findProbFile,
    getDefaultProbSaveLocation,
    hydrateLoadedProblem,
    prepareProblemForSave,
} from './utils/probPath';

const getWorkspaceRoot = (srcPath: string): string | undefined => {
    const folder = vscode.workspace.getWorkspaceFolder(
        vscode.Uri.file(srcPath),
    );
    if (folder) {
        return folder.uri.fsPath;
    }
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
};

/**
 * Find an existing `.prob` file for `srcPath`, searching the source file's
 * `.cph` directory first, then any configured `probSaveLocation`, then the
 * project/workspace root's `.cph` directory, then any custom save location
 * preference.
 */
export const getExistingProbLocation = (srcPath: string): string | null => {
    const savePreference = getSaveLocationPref();
    const probSaveLocationTemplate = getProbSaveLocationPref();
    const workspaceRoot = getWorkspaceRoot(srcPath);
    return findProbFile(
        srcPath,
        savePreference,
        workspaceRoot,
        probSaveLocationTemplate,
    );
};

/**
 *  Get the location (file path) to save the generated problem file in.
 *  If an existing `.prob` file is detected (in the source file's `.cph` folder,
 *  configured `probSaveLocation`, project root `.cph` folder, or save
 *  location), returns that path; otherwise returns the default portable path
 *  using the extension `.prob`.
 *
 *  @param srcPath location of the source code
 *  @param problem optional problem metadata for resolving path template tokens
 */
export const getProbSaveLocation = (
    srcPath: string,
    problem?: Pick<Problem, 'name' | 'url' | 'group'>,
): string => {
    const savePreference = getSaveLocationPref();
    const probSaveLocationTemplate = getProbSaveLocationPref();
    const workspaceRoot = getWorkspaceRoot(srcPath);
    return (
        findProbFile(
            srcPath,
            savePreference,
            workspaceRoot,
            probSaveLocationTemplate,
        ) ??
        getDefaultProbSaveLocation(
            srcPath,
            savePreference,
            workspaceRoot,
            probSaveLocationTemplate,
            problem,
        )
    );
};

/** Get the problem for a source, `null` if does not exist on the filesystem. */
export const getProblem = (srcPath: string): Problem | null => {
    const probPath = getExistingProbLocation(srcPath);
    if (!probPath) {
        return null;
    }
    try {
        const problem = fs.readFileSync(probPath).toString();
        const parsed: Problem = JSON.parse(problem);
        return hydrateLoadedProblem(parsed, srcPath);
    } catch (err) {
        return null;
    }
};

/** Save the problem (metadata) with portable non-absolute paths */
export const saveProblem = (srcPath: string, problem: Problem) => {
    const probPath = getProbSaveLocation(srcPath, problem);
    const probDir = path.dirname(probPath);

    if (!fs.existsSync(probDir)) {
        globalThis.logger.log('Making .cph folder');
        fs.mkdirSync(probDir, { recursive: true });
    }

    const problemToSave = prepareProblemForSave(problem, srcPath, probPath);
    try {
        fs.writeFileSync(probPath, JSON.stringify(problemToSave));
    } catch (err) {
        throw new Error(err as string);
    }
};
