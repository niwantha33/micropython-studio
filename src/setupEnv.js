/**
 * setupEnv.js
 * Virtual environment setup and Python dependency installation
 * @license MIT
 * @version 2.0
 * @author  Niwantha Meepage
 */

const vscode = require('vscode');
const { findPythonCommand } = require('./pythonCommand');
const path = require('path');
const fs = require('fs').promises;
const { runCommand } = require('./runCommand');
const { getMicropythonStudioPath, getVenvPythonPath } = require('./commonFxn');

function getConfiguredPythonPath() {
    return vscode.workspace.getConfiguration('micropython-ide').get('pythonPath', '');
}

async function exists(filePath) {
    try {
        await fs.access(filePath);
        return true;
    } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
    }
}

/**
 * Set up a Python virtual environment with all MicroPython tools.
 * Creates ~/.micropython-studio/.venv and installs dependencies.
 *
 * @param {vscode.ExtensionContext} context
 * @param {vscode.OutputChannel} outputChannel
 * @returns {Promise<string>} Path to the venv Python executable
 */
async function setupVirtualEnv(context, outputChannel) {
    const micropythonStudioDir = getMicropythonStudioPath();
    const venvPath = path.join(micropythonStudioDir, '.venv');
    const requirementsPath = path.resolve(path.join(context.extensionPath, 'requirements.txt'));

    try {
        // Create base directory
        await fs.mkdir(micropythonStudioDir, { recursive: true });

        const venvPython = getVenvPythonPath(venvPath);
        // A failed setup can leave a directory without an interpreter.
        // Never delete an existing environment or assume the folder alone is valid.
        const venvExists = await exists(venvPython);

        if (venvExists) {
            try {
                await findPythonCommand({ pythonPath: venvPython });
            } catch (error) {
                throw new Error('Existing Studio virtual environment requires CPython 3.10+ with venv. Preserve or rename the old environment before running setup again. ' + error.message);
            }
            outputChannel.appendLine('Virtual environment exists. Installing new packages...');
        } else {
            const python = await findPythonCommand({ pythonPath: getConfiguredPythonPath() });
            outputChannel.appendLine('Setting up MicroPython virtual environment...');
            await runCommand(outputChannel, python.command, [...python.args, '-m', 'venv', venvPath], micropythonStudioDir);
            await runCommand(outputChannel, venvPython, ['-m', 'pip', 'install', '--upgrade', 'pip'], micropythonStudioDir);
        }

        // A broken or missing package manifest is not permission to install
        // unreviewed versions. Always use the shipped version baseline.
        if (!await exists(requirementsPath)) {
            throw new Error('Studio host requirements are missing. Reinstall the extension.');
        }
        // Detect retired packages before updating an old environment. The
        // user's existing files are never removed by setup.
        if (venvExists) {
            const check = 'from importlib.metadata import distributions; names = {d.metadata["Name"].lower().replace("_", "-") for d in distributions() if d.metadata["Name"]}; assert not names.intersection({"mpflash", "diskcache"}), "Preserve/rename the old Studio venv and rerun setup: retired MPFlash/DiskCache present"';
            try {
                await runCommand(outputChannel, venvPython, ['-I', '-c', check], micropythonStudioDir);
            } catch (error) {
                throw new Error('Existing Studio environment needs migration. Preserve or rename the old .venv and run setup again. ' + error.message);
            }
        }
        await runCommand(outputChannel, venvPython, ['-m', 'pip', 'install', '-r', requirementsPath], micropythonStudioDir);
        await runCommand(outputChannel, venvPython, ['-m', 'pip', 'check'], micropythonStudioDir);
        await runCommand(outputChannel, venvPython, [path.join(context.extensionPath, 'src', 'host_tool_versions.py')], micropythonStudioDir);

        vscode.window.showInformationMessage(
            venvExists ? 'Packages updated successfully!' : 'Virtual environment setup complete!'
        );
        return venvPython;
    } catch (error) {
        vscode.window.showErrorMessage(`Virtual environment setup failed: ${error.message}`);
        console.error('Venv setup error:', error);
        throw error;
    }
}

module.exports = { setupVirtualEnv, getConfiguredPythonPath };