import fs from 'fs';
import path from 'path';
import * as vscode from 'vscode';
import {
    storeSubmitProblem,
    submitKattisProblem,
    hasSubmitServerFailed,
} from '../companion';
import config from '../config';
import { killRunning } from '../executions';
import { getExistingProbLocation, saveProblem } from '../parser';
import {
    LangNames,
    Problem,
    VSToWebViewMessage,
    WebviewToVSEvent,
} from '../types';
import { deleteProblemFile, getProblemForDocument } from '../utils';
import {
    getPortableProbFileName,
    getTargetSrcPathForLanguage,
    prepareProblemForSave,
} from '../utils/probPath';
import { runSingleAndSave } from './processRunSingle';
import runAllAndSave from './processRunAll';
import runTestCases from '../runTestCases';
import {
    getAutoShowJudgePref,
    getRemoteServerAddressPref,
    getLiveUserCountPref,
    getRetainWebviewContextPref,
    getDefaultOnlineJudge,
    getHideOutputDifferencePref,
    updatePreference,
    getPythonCommand,
} from '../preferences';
import { setOnlineJudgeEnv, onlineJudgeEnv } from '../compiler';
import { translations } from './translations';
import { serializeForInlineScript } from '../utilsPure';

class JudgeViewProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'cph.judgeView';

    private _view?: vscode.WebviewView;

    private messageBuffer: VSToWebViewMessage[] = [];

    public isViewUninitialized() {
        return this._view === undefined;
    }

    constructor(private readonly _extensionUri: vscode.Uri) {}

    public resolveWebviewView(webviewView: vscode.WebviewView) {
        this._view = webviewView;

        webviewView.webview.options = {
            // Allow scripts in the webview
            enableScripts: true,
            localResourceRoots: [this._extensionUri],
        };

        webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

        webviewView.webview.onDidReceiveMessage(
            async (message: WebviewToVSEvent) => {
                globalThis.logger.log('Got from webview', message);
                switch (message.command) {
                    case 'run-single-and-save': {
                        const problem = message.problem;
                        const id = message.id;
                        runSingleAndSave(problem, id);
                        break;
                    }

                    case 'run-all-and-save': {
                        const problem = message.problem;
                        runAllAndSave(problem);
                        break;
                    }

                    case 'save': {
                        if (
                            this.problemPath &&
                            path.resolve(this.problemPath).toLowerCase() !==
                                path
                                    .resolve(message.problem.srcPath)
                                    .toLowerCase() &&
                            !fs.existsSync(message.problem.srcPath)
                        ) {
                            break;
                        }
                        saveProblem(message.problem.srcPath, message.problem);
                        break;
                    }

                    case 'kill-running': {
                        killRunning();
                        break;
                    }

                    case 'get-ext-logs': {
                        this.sendExtLogs();
                        break;
                    }

                    case 'delete-tcs': {
                        this.extensionToJudgeViewMessage({
                            command: 'new-problem',
                            problem: undefined,
                            onlineJudgeEnv: getDefaultOnlineJudge(),
                        });
                        await deleteProblemFile(message.problem.srcPath);
                        break;
                    }

                    case 'submitCf': {
                        storeSubmitProblem(message.problem);
                        if (hasSubmitServerFailed()) {
                            this.extensionToJudgeViewMessage({
                                command: 'submit-server-failed',
                                port: config.port,
                            });
                        }
                        break;
                    }

                    case 'submitCSES': {
                        storeSubmitProblem(message.problem);
                        if (hasSubmitServerFailed()) {
                            this.extensionToJudgeViewMessage({
                                command: 'submit-server-failed',
                                port: config.port,
                            });
                        }
                        break;
                    }
                    case 'submitKattis': {
                        submitKattisProblem(message.problem);
                        break;
                    }

                    case 'online-judge-env': {
                        switch (message.value) {
                            case 'true': {
                                setOnlineJudgeEnv(true);
                                break;
                            }
                            case 'false': {
                                setOnlineJudgeEnv(false);
                                break;
                            }
                            case 'default': {
                                const val = getDefaultOnlineJudge();
                                setOnlineJudgeEnv(val);
                                this.extensionToJudgeViewMessage({
                                    command: 'update-online-judge-env',
                                    value: val,
                                });
                                break;
                            }
                        }
                        break;
                    }

                    case 'get-initial-problem': {
                        this.getInitialProblem();
                        break;
                    }

                    case 'set-hide-output-diff': {
                        // message.value expected boolean
                        try {
                            await updatePreference(
                                'general.hideOutputDifference',
                                message.value,
                                vscode.ConfigurationTarget.Global,
                            );
                        } catch (err) {
                            globalThis.logger.error(
                                'Failed to update preference',
                                err,
                            );
                        }
                        break;
                    }

                    case 'create-local-problem': {
                        runTestCases();
                        break;
                    }

                    case 'url': {
                        vscode.env.openExternal(vscode.Uri.parse(message.url));
                        break;
                    }

                    case 'open-settings': {
                        vscode.commands.executeCommand(
                            'workbench.action.openSettings',
                            '@ext:DivyanshuAgrawal.competitive-programming-helper',
                        );
                        break;
                    }

                    case 'open-file': {
                        try {
                            const doc = await vscode.workspace.openTextDocument(
                                message.path,
                            );
                            await vscode.window.showTextDocument(
                                doc,
                                vscode.ViewColumn.One,
                            );
                        } catch (err: any) {
                            globalThis.logger.error('Failed to open file', err);
                            vscode.window.showErrorMessage(
                                `Failed to open file: ${err.message}`,
                            );
                        }
                        break;
                    }

                    case 'change-language': {
                        await this.changeProblemLanguage(
                            message.problem,
                            message.language,
                        );
                        break;
                    }

                    default: {
                        globalThis.logger.error(
                            'Unknown event received from webview',
                        );
                    }
                }
            },
        );
    }

    private async changeProblemLanguage(
        problem: Problem,
        targetLanguage: LangNames,
    ) {
        const samePath = (a: string, b: string): boolean => {
            const ra = path.resolve(a);
            const rb = path.resolve(b);
            return process.platform === 'win32'
                ? ra.toLowerCase() === rb.toLowerCase()
                : ra === rb;
        };

        const targetExt = config.extensions[targetLanguage];
        if (!targetExt) {
            vscode.window.showErrorMessage(
                `Unsupported target language: ${targetLanguage}`,
            );
            return;
        }

        const activeEditor = vscode.window.activeTextEditor;
        const activePath =
            activeEditor?.document.uri.scheme === 'file'
                ? activeEditor.document.fileName
                : undefined;
        const oldSrcPath =
            problem.srcPath && fs.existsSync(problem.srcPath)
                ? problem.srcPath
                : activePath || problem.srcPath;

        if (!oldSrcPath) {
            vscode.window.showErrorMessage(
                'Could not determine the active problem source file.',
            );
            return;
        }

        const newSrcPath = getTargetSrcPathForLanguage(oldSrcPath, targetExt);
        if (samePath(newSrcPath, oldSrcPath)) {
            return;
        }

        globalThis.logger.log(
            'Changing problem language:',
            oldSrcPath,
            '->',
            newSrcPath,
        );

        const openDoc = vscode.workspace.textDocuments.find((d) =>
            samePath(d.fileName, oldSrcPath),
        );
        const visibleEditor = vscode.window.visibleTextEditors.find((ed) =>
            samePath(ed.document.fileName, oldSrcPath),
        );
        const targetViewColumn =
            visibleEditor?.viewColumn ?? vscode.ViewColumn.One;

        const oldProbPath = getExistingProbLocation(oldSrcPath);
        const updatedProblem: Problem = {
            ...problem,
            srcPath: newSrcPath,
        };

        try {
            if (openDoc && openDoc.isDirty) {
                await openDoc.save();
            }

            let content = '';
            if (openDoc) {
                content = openDoc.getText();
            } else if (fs.existsSync(oldSrcPath)) {
                content = fs.readFileSync(oldSrcPath, 'utf8');
            }

            let shouldRename = true;
            let overwrite = false;
            if (fs.existsSync(newSrcPath)) {
                const choice = await vscode.window.showWarningMessage(
                    `File "${path.basename(newSrcPath)}" already exists.`,
                    'Overwrite',
                    'Open Existing',
                );
                if (!choice) {
                    return;
                }
                if (choice === 'Overwrite') {
                    overwrite = true;
                } else {
                    shouldRename = false;
                }
            }

            // Persist the new .prob file first so editor listeners find it immediately
            let newProbPath: string;
            if (oldProbPath) {
                newProbPath = path.join(
                    path.dirname(oldProbPath),
                    getPortableProbFileName(newSrcPath),
                );
                const probDir = path.dirname(newProbPath);
                if (!fs.existsSync(probDir)) {
                    fs.mkdirSync(probDir, { recursive: true });
                }
                const toSave = prepareProblemForSave(
                    updatedProblem,
                    newSrcPath,
                    newProbPath,
                );
                fs.writeFileSync(newProbPath, JSON.stringify(toSave));
            } else {
                saveProblem(newSrcPath, updatedProblem);
                newProbPath = getExistingProbLocation(newSrcPath) || '';
            }

            if (shouldRename) {
                const oldUri = vscode.Uri.file(oldSrcPath);
                const newUri = vscode.Uri.file(newSrcPath);
                let renamedViaVsCode = false;

                if (fs.existsSync(oldSrcPath)) {
                    try {
                        await vscode.workspace.fs.rename(oldUri, newUri, {
                            overwrite,
                        });
                        renamedViaVsCode = true;
                    } catch (renameErr) {
                        globalThis.logger.warn(
                            'vscode.workspace.fs.rename failed, falling back to fs.renameSync',
                            renameErr,
                        );
                    }

                    if (!renamedViaVsCode || !fs.existsSync(newSrcPath)) {
                        if (fs.existsSync(oldSrcPath)) {
                            fs.renameSync(oldSrcPath, newSrcPath);
                        } else if (!fs.existsSync(newSrcPath)) {
                            fs.writeFileSync(newSrcPath, content, 'utf8');
                        }
                    }
                } else {
                    const newDir = path.dirname(newSrcPath);
                    if (!fs.existsSync(newDir)) {
                        fs.mkdirSync(newDir, { recursive: true });
                    }
                    fs.writeFileSync(newSrcPath, content, 'utf8');
                }

                if (
                    oldProbPath &&
                    newProbPath &&
                    !samePath(oldProbPath, newProbPath) &&
                    fs.existsSync(oldProbPath)
                ) {
                    fs.unlinkSync(oldProbPath);
                }
            }

            const doc = await vscode.workspace.openTextDocument(
                vscode.Uri.file(newSrcPath),
            );
            await vscode.window.showTextDocument(doc, targetViewColumn);

            // Close the stale tab for the old filename if still open
            const tabGroupsApi = (vscode.window as any).tabGroups;
            if (shouldRename && tabGroupsApi?.all) {
                for (const group of tabGroupsApi.all) {
                    for (const tab of group.tabs) {
                        const tabUri = tab.input?.uri;
                        if (
                            tabUri &&
                            tabUri.scheme === 'file' &&
                            samePath(tabUri.fsPath, oldSrcPath)
                        ) {
                            try {
                                await tabGroupsApi.close(tab);
                            } catch {
                                // Ignore if tab was already closed
                            }
                        }
                    }
                }
            }

            this.problemPath = newSrcPath;
            this.extensionToJudgeViewMessage({
                command: 'new-problem',
                problem: updatedProblem,
            });
        } catch (err: any) {
            globalThis.logger.error('Failed to change problem language', err);
            vscode.window.showErrorMessage(
                `Failed to change language: ${err?.message || String(err)}`,
            );
        }
    }

    private sendExtLogs() {
        this.extensionToJudgeViewMessage({
            command: 'ext-logs',
            logs: globalThis.storedLogs,
        });
    }

    private getInitialProblem() {
        const doc = vscode.window.activeTextEditor?.document;
        this.extensionToJudgeViewMessage({
            command: 'new-problem',
            problem: getProblemForDocument(doc),
            onlineJudgeEnv: onlineJudgeEnv,
        });

        if (hasSubmitServerFailed()) {
            this.extensionToJudgeViewMessage({
                command: 'submit-server-failed',
                port: config.port,
            });
        }

        // also load any messages from before that were lost.
        this.messageBuffer.forEach((message) => {
            globalThis.logger.log('Restored buffer command', message.command);
            this._view?.webview.postMessage(message);
        });

        this.messageBuffer = [];

        return;
    }

    public problemPath: string | undefined;

    public async focus() {
        globalThis.logger.log('focusing');
        if (!this._view) {
            await vscode.commands.executeCommand('cph.judgeView.focus');
        } else {
            this._view.show?.(true);
        }
    }

    private focusIfNeeded = (message: VSToWebViewMessage) => {
        globalThis.logger.log(message.command);

        switch (message.command) {
            case 'waiting-for-submit':
            case 'compiling-start':
            case 'compilation-error':
            case 'run-all': {
                this.focus();
            }
        }

        if (
            message.command === 'new-problem' &&
            message.problem !== undefined &&
            getAutoShowJudgePref()
        ) {
            this.focus();
        }
    };

    /** Posts a message to the webview. */
    public extensionToJudgeViewMessage = async (
        message: VSToWebViewMessage,
    ) => {
        if (message.command === 'new-problem') {
            message.onlineJudgeEnv = message.onlineJudgeEnv ?? onlineJudgeEnv;
        }
        this.focusIfNeeded(message);
        if (
            (this._view && this._view.visible) ||
            (this._view && getRetainWebviewContextPref())
        ) {
            // Always focus on the view whenever a command is posted. Meh.
            // this._view.show?.(true); // `show` is not implemented in 1.49 but is for 1.50 insiders
            this._view.webview.postMessage(message);
            if (message.command !== 'submit-finished') {
                globalThis.logger.log('View got message', message);
            }
            if (message.command === 'new-problem') {
                if (message.problem === undefined) {
                    this.problemPath = undefined;
                } else {
                    this.problemPath = message.problem.srcPath;
                }
            }
        } else {
            if (message.command !== 'new-problem') {
                globalThis.logger.log('Pushing to buffer', message.command);
                this.messageBuffer.push(message);
            } else {
                this.messageBuffer = [];
            }
        }
    };

    private _getHtmlForWebview(webview: vscode.Webview) {
        const styleUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, 'dist', 'app.css'),
        );

        const remoteServerAddress = getRemoteServerAddressPref();

        const showLiveUserCount = getLiveUserCountPref();

        const codiconsUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, 'dist', 'codicon.css'),
        );

        const generatedJsonUri = webview.asWebviewUri(
            vscode.Uri.joinPath(
                this._extensionUri,
                'dist',
                'static',
                'generated.json',
            ),
        );

        const scriptUri = webview.asWebviewUri(
            vscode.Uri.joinPath(
                this._extensionUri,
                'dist',
                'frontend.module.js',
            ),
        );

        const meowAudioUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, 'dist', 'meow.mp3'),
        );

        const remoteMessage = globalThis.remoteMessage
            ? globalThis.remoteMessage.trim()
            : ' ';

        const locale = vscode.env.language;
        const translation = translations[locale] || translations['en'];

        let pythonCommand = getPythonCommand();
        if (process.platform === 'win32' && pythonCommand === 'python3') {
            pythonCommand = 'python';
        }

        const initialState = serializeForInlineScript({
            meowAudioUri: meowAudioUri.toString(),
            remoteMessage,
            generatedJsonUri: generatedJsonUri.toString(),
            remoteServerAddress,
            showLiveUserCount,
            showOutputDifference: !getHideOutputDifferencePref(),
            translations: translation,
            pythonCommand,
            cphSubmitServerFailed: hasSubmitServerFailed(),
            cphSubmitServerPort: config.port,
        });

        const html = `
            <!DOCTYPE html>
            <html>
                <head>
                    <link rel="stylesheet" href="${styleUri}" />
                    <link rel="stylesheet" href="${codiconsUri}" />
                    <meta charset="UTF-8" />
                </head>
                <body>
                    <div id="app">
                        An error occurred! Restarting VS Code may solve the
                        issue. If not, please
                        <a href="https://github.com/agrawal-d/cph/issues"
                            >report the bug on GitHub</a
                        >.
                    </div>
                    <script>
                        // Since the react script takes time to load, the problem is sent to the webview before it has even loaded.
                        // So, for the initial request, ask for it again.
                        window.vscodeApi = acquireVsCodeApi();
                        Object.assign(window, ${initialState});

                        document.addEventListener(
                            'DOMContentLoaded',
                            (event) => {
                                vscodeApi.postMessage({
                                    command: 'get-initial-problem',
                                });
                                vscodeApi.postMessage({
                                    command: 'online-judge-env',
                                    value: 'default',
                                });
                                globalThis.logger.log("Requested initial problem");
                            },
                        );
                    </script>
                    <script src="${scriptUri}"></script>
                </body>
            </html>
        `;

        return html;
    }
}

export default JudgeViewProvider;
