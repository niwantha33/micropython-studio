/**
 * Setup and recover the Studio Python environment without deleting a customer's venv.
 * @license MIT
 */
const vscode = require('vscode');
const { findPythonCommand } = require('./pythonCommand');
const path = require('path');
const fs = require('fs').promises;
const { runCommand } = require('./runCommand');
const { getMicropythonStudioPath, getVenvPythonPath } = require('./commonFxn');
const { inspectEnvironment, verifyBasePython, withSetupLock, prepareEnvironment } = require('./environmentMigration');
const { readJournal, writeJournal, newAttempt, requiresRestart, requiresRepair, failureState } = require('./environmentRecovery');
const connectionManager = require('./connectionManager');
const wsQueue = require('./wsQueue');

function getConfiguredPythonPath() {
    return vscode.workspace.getConfiguration('micropython-ide').get('pythonPath', '');
}

function ensureIdle() {
    if (connectionManager.isConnected || connectionManager.daemonProcess ||
        connectionManager.isReconnecting || connectionManager._connectPromise ||
        wsQueue.pending || vscode.debug.activeDebugSession) {
        throw new Error('Disconnect devices and stop debugging or device operations before setting up the environment.');
    }
}

async function setupVirtualEnv(context, outputChannel) {
    const studio = getMicropythonStudioPath();
    const root = path.join(studio, '.venv');
    const python = getVenvPythonPath(root);
    const requirements = path.resolve(context.extensionPath, 'requirements.txt');
    const checker = path.join(context.extensionPath, 'src', 'host_tool_versions.py');
    let restartConfirmed = false;
    let attempt = null;
    let failure = null;

    async function confirmRecovery() {
        if (restartConfirmed) return true;
        const answer = await vscode.window.showWarningMessage(
            'A previous Studio environment setup may have been interrupted. ' +
            'Restart your computer before retrying so that no previous Python installer or device tool can still be running. ' +
            'After restarting, close other Studio windows and confirm below. No existing environment or backup will be deleted.',
            { modal: true }, 'Computer Restarted — Recover');
        restartConfirmed = answer === 'Computer Restarted — Recover';
        return restartConfirmed;
    }

    async function save(update) {
        const next = { ...attempt, ...update };
        await writeJournal(studio, next);
        attempt = next;
    }

    async function validate() {
        ensureIdle();
        await runCommand(outputChannel, python, ['-I', '-m', 'pip', 'check'], studio);
        await runCommand(outputChannel, python, ['-I', checker], studio);
        const diagnosis = await inspectEnvironment(root, python);
        if (diagnosis.state !== 'COMPATIBLE') throw new Error('Final environment compatibility check failed.');
    }

    try {
        // Verify the shipped inputs before making any environment changes.
        await fs.access(requirements);
        await fs.access(checker);
        return await withSetupLock(studio, async () => {
            ensureIdle();
            const previous = await readJournal(studio);
            if (requiresRestart(previous) && !await confirmRecovery()) {
                outputChannel.appendLine('Interrupted setup recovery deferred. Existing files preserved.');
                return null;
            }

            let forceRepair = requiresRepair(previous);
            const initial = await inspectEnvironment(root, python);
            // Never update a working environment in place. Reuse it only if
            // the actual shipped pins and compatibility checks already pass.
            if (!forceRepair && initial.state === 'COMPATIBLE') {
                try {
                    await validate();
                    vscode.window.showInformationMessage('MicroPython Studio environment is ready.');
                    return python;
                } catch (error) {
                    if (failureState(error) === 'UNCERTAIN') {
                        attempt = newAttempt();
                        await save({ state: 'UNCERTAIN', phase: 'VALIDATE' });
                        failure = 'UNCERTAIN';
                        throw error;
                    }
                    forceRepair = true;
                }
            }

            const inspect = async () => {
                const result = await inspectEnvironment(root, python);
                if (forceRepair && result.state === 'COMPATIBLE') {
                    return { state: 'INCOMPLETE', reason: 'Previous setup or dependency validation did not complete successfully.' };
                }
                return result;
            };

            try {
                const prepared = await prepareEnvironment({
                    root, python, inspect,
                    verifyCreated: () => inspectEnvironment(root, python),
                    ensureIdle,
                    consent: async (diagnosis) => {
                        const answer = await vscode.window.showWarningMessage(
                            'MicroPython Studio environment repair required. ' + diagnosis.reason +
                            ' Studio will preserve the existing environment and create a clean replacement. ' +
                            'Close other Studio windows and stop all Python and device tools before continuing. Projects and device configuration are not changed.',
                            { modal: true }, 'Repair Environment');
                        return answer === 'Repair Environment';
                    },
                    basePython: async () => verifyBasePython(await findPythonCommand({
                        pythonPath: getConfiguredPythonPath()
                    })),
                    beforeMutation: async () => {
                        // Persist intent before any rename, directory creation or installer.
                        const next = newAttempt();
                        await writeJournal(studio, next);
                        attempt = next;
                    },
                    onBackup: async (backup) => {
                        await save({ backup: path.basename(backup) });
                        outputChannel.appendLine('Previous environment preserved in a unique .venv-backup directory.');
                    },
                    create: async (host, destination) => {
                        await save({ phase: 'CREATE' });
                        ensureIdle();
                        outputChannel.appendLine('Creating clean Studio Python environment...');
                        await runCommand(outputChannel, host.command, [...host.args, '-I', '-m', 'venv', destination], studio);
                        await runCommand(outputChannel, python, ['-I', '-m', 'pip', 'install', '--upgrade', 'pip'], studio);
                    }
                });
                if (prepared.state === 'CANCELLED') {
                    outputChannel.appendLine('Environment repair cancelled. Existing environment unchanged.');
                    return null;
                }
                // A concurrent external edit may have changed the diagnosis.
                // Do not mutate a compatible environment without a journal.
                if (!attempt) throw new Error('Environment changed during setup. Run setup again.');
                ensureIdle();
                await save({ phase: 'INSTALL' });
                outputChannel.appendLine('Installing Studio host-tool requirements...');
                await runCommand(outputChannel, python, ['-I', '-m', 'pip', 'install', '-r', requirements], studio);
                await save({ phase: 'VALIDATE' });
                await validate();
                await save({ state: 'READY', phase: 'COMPLETE' });
                vscode.window.showInformationMessage(prepared.backup || forceRepair
                    ? 'Environment repaired successfully. Previous backups preserved.'
                    : 'MicroPython Studio environment is ready.');
                return python;
            } catch (error) {
                if (attempt && attempt.state === 'RUNNING') {
                    failure = failureState(error);
                    try { await save({ state: failure }); }
                    catch (_) {
                        // The last durable RUNNING record still requires restart.
                        failure = 'UNCERTAIN';
                        outputChannel.appendLine('Recovery journal update failed. Restart before retrying.');
                    }
                }
                throw error;
            }
        }, fs, { confirmRecovery });
    } catch (error) {
        if (failure === 'FAILED') {
            outputChannel.appendLine('Installation did not complete. Previous backups and incomplete environment retained.');
            const action = await vscode.window.showErrorMessage(
                'Environment setup failed. Studio preserved existing files. Check internet access, disk space or permissions, then retry.',
                'Retry Setup');
            // The previous lease has been released. Retry starts a fresh preflight.
            if (action === 'Retry Setup') return setupVirtualEnv(context, outputChannel);
        } else if (failure === 'UNCERTAIN') {
            vscode.window.showErrorMessage('Environment setup was interrupted. Restart your computer, then run Setup Development Environment again. Previous backups are preserved.');
        } else {
            vscode.window.showErrorMessage('Environment setup failed: ' + error.message);
        }
        throw error;
    }
}

module.exports = { setupVirtualEnv, getConfiguredPythonPath };
