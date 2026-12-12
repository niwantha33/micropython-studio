/**
 * Setup the Studio Python environment without deleting a customer's legacy venv.
 * @license MIT
 */
const vscode = require('vscode');
const { findPythonCommand } = require('./pythonCommand');
const path = require('path');
const fs = require('fs').promises;
const { runCommand } = require('./runCommand');
const { getMicropythonStudioPath, getVenvPythonPath } = require('./commonFxn');
const { inspectEnvironment, verifyBasePython, withSetupLock, prepareEnvironment } = require('./environmentMigration');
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
    let preserved = false;
    try {
        // Verify the shipped inputs before making any changes.
        await fs.access(requirements);
        await fs.access(path.join(context.extensionPath, 'src', 'host_tool_versions.py'));
        return await withSetupLock(studio, async () => {
            ensureIdle();
            const prepared = await prepareEnvironment({
                root, python,
                inspect: () => inspectEnvironment(root, python),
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
                onBackup: () => {
                    preserved = true;
                    outputChannel.appendLine('Previous environment preserved in a unique .venv-backup directory.');
                },
                create: async (host, destination) => {
                    outputChannel.appendLine('Creating clean Studio Python environment...');
                    await runCommand(outputChannel, host.command, [...host.args, '-I', '-m', 'venv', destination], studio);
                    await runCommand(outputChannel, python, ['-I', '-m', 'pip', 'install', '--upgrade', 'pip'], studio);
                }
            });
            if (prepared.state === 'CANCELLED') {
                outputChannel.appendLine('Environment repair cancelled. Existing environment unchanged.');
                return null;
            }
            ensureIdle();
            outputChannel.appendLine('Installing Studio host-tool requirements...');
            await runCommand(outputChannel, python, ['-I', '-m', 'pip', 'install', '-r', requirements], studio);
            await runCommand(outputChannel, python, ['-I', '-m', 'pip', 'check'], studio);
            await runCommand(outputChannel, python, ['-I', path.join(context.extensionPath, 'src', 'host_tool_versions.py')], studio);
            const diagnosis = await inspectEnvironment(root, python);
            if (diagnosis.state !== 'COMPATIBLE') throw new Error('Final environment compatibility check failed.');
            vscode.window.showInformationMessage(preserved
                ? 'Environment repaired successfully. Previous environment preserved.'
                : 'MicroPython Studio environment is ready.');
            return python;
        });
    } catch (error) {
        const message = preserved
            ? 'Environment repair failed. The previous environment is preserved; do not reactivate retired packages. See Studio output for details.'
            : 'Environment setup failed: ' + error.message;
        vscode.window.showErrorMessage(message);
        throw error;
    }
}

module.exports = { setupVirtualEnv, getConfiguredPythonPath };
