/**
 * createNewProject.js
 * Project creation wizard for MicroPython projects
 * @license MIT
 * @version 2.0
 * @author  Niwantha Meepage
 */

const vscode = require('vscode');
const path = require('path');
const fs = require('fs').promises;
const { execFile } = require('./environmentUse');
const { getVenvPythonPathFolder, getVenvPythonPath, getMicropythonStudioPath } = require('./commonFxn');
const { runCommand } = require('./runCommand');
const { parseOnboardingPorts } = require('./onboardingPorts');
const { isSafeProjectName, resolveProjectDirectory } = require('./pathSafety');
const {
    languageOption, mcuOptions_MP,
    rpBoards_MP, espBoards_MP, stmBoards_MP,
    samBoards_MP, nrfBoards_MP, raBoards_MP, xbeeBoards_MP, mix_MP,
    mcuOptions_CP,
    rpBoards_CP, espBoards_CP, samBoards_CP, nrfBoards_CP
} = require('./mcuOption');

/**
 * Board family to board list mapping.
 * Avoids long if-else chains.
 */
const BOARD_MAP = {
    'RP2': rpBoards_MP,
    'ESP': espBoards_MP,
    'STM': stmBoards_MP,
    'SAM': samBoards_MP,
    'NRF': nrfBoards_MP,
    'RA': raBoards_MP,
    'XBee': xbeeBoards_MP,
    'Any': mix_MP
};

const CP_BOARD_MAP = {
    'RP2': rpBoards_CP,
    'ESP': espBoards_CP,
    'SAM': samBoards_CP,
    'NRF': nrfBoards_CP
};

/**
 * Get the appropriate pip stub package name for a given MCU target/family.
 */
function getStubPackageForBoard(mcuTarget, mcuFamily, isCircuitPython) {
    if (isCircuitPython) return 'circuitpython-stubs';
    if (mcuTarget.startsWith('esp32')) return 'micropython-esp32-stubs';
    if (mcuTarget.startsWith('esp8266')) return 'micropython-esp8266-stubs';
    if (mcuTarget.startsWith('rp2') || mcuFamily === 'RP2') return 'micropython-rp2-stubs';
    if (mcuTarget.startsWith('stm32') || mcuFamily === 'STM') return 'micropython-stm32-stubs';
    if (mcuFamily === 'SAM') return 'micropython-samd-stubs';
    if (mcuFamily === 'XBee') return 'xbee-stubs';
    return 'micropython-stubber'; // Generic fallback
}

/**
 * Scan removable drives for a CircuitPython device (identified by boot_out.txt in root).
 * Windows only — returns e.g. 'D:\' or null if not found.
 * @returns {Promise<string|null>}
 */
async function findCircuitPythonDrive() {
    if (process.platform !== 'win32') return null;
    for (let c = 68; c <= 90; c++) { // D → Z
        const drive = String.fromCharCode(c) + ':\\';
        try {
            await fs.access(path.join(drive, 'boot_out.txt'));
            return drive;
        } catch (_) { }
    }
    return null;
}

/**
 * Build the full project configuration dictionary from user input and folder selection.
 */
async function buildProjectConfig(configDict, folderUri) {
    configDict.parentPath = folderUri[0].fsPath;
    configDict.projectDir = resolveProjectDirectory(configDict.parentPath, configDict.projectName);
    // CircuitPython: deviceCodeDir is the device drive, resolved later in createNewProject
    // MicroPython: deviceCodeDir is the local main/ folder
    configDict.deviceCodeDir = path.join(configDict.projectDir, 'main');
    configDict.settingsDir = path.join(configDict.projectDir, '.vscode');
    configDict.projectExists = await fs.access(configDict.projectDir).then(() => true).catch(() => false);
    return configDict;
}

/**
 * Walk the user through MCU and board selection via quick-pick dialogs.
 * @returns {Promise<object|undefined>} Config dict, or undefined if user cancelled
 */
async function selectMcuAndBoard() {
    const configDict = {};

    // 1. Project name
    const projectName = await vscode.window.showInputBox({
        prompt: 'Enter project name (CPython 3.10+ with venv recommended for development tools)',
        placeHolder: 'e.g. my-micropython-project',
        validateInput: value => {
            if (!value) return 'Project name is required';
            if (!isSafeProjectName(value)) return 'Project name must be a single safe folder name (no reserved names or traversal).';
            return null;
        }
    });
    if (!projectName) return;
    configDict.projectName = projectName;

    // 2. Programming language
    const progLanguage = await vscode.window.showQuickPick(languageOption, {
        placeHolder: 'Select target programming language'
    });
    if (!progLanguage) return;
    configDict.progLanguage = progLanguage;

    const isCircuitPython = progLanguage === 'CircuitPython';

    // 3. MCU family
    const mcuFamilies = isCircuitPython ? mcuOptions_CP : mcuOptions_MP;
    const selectedMcuFamily = await vscode.window.showQuickPick(mcuFamilies, {
        placeHolder: 'Select target microcontroller family'
    });
    if (!selectedMcuFamily) return;
    configDict.selectedMcuFamily = selectedMcuFamily;

    // 4. Specific board
    const boardList = isCircuitPython
        ? (CP_BOARD_MAP[selectedMcuFamily] || samBoards_CP)
        : (BOARD_MAP[selectedMcuFamily] || mix_MP);
    const selectedMcuTarget = await vscode.window.showQuickPick(boardList, {
        placeHolder: 'Select target microcontroller'
    });
    if (!selectedMcuTarget) return;
    configDict.selectedMcuTarget = selectedMcuTarget;

    // 5. Project folder location
    const folderUri = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        openLabel: 'Select Project Folder Location'
    });
    if (!folderUri || folderUri.length === 0) return;

    return await buildProjectConfig(configDict, folderUri);
}

/**
 * Detect connected devices and let the user pick one.
 * @returns {Promise<{port: string|null, vidpid: string|null}|undefined>}
 */
async function detectAndSelectDevice() {
    const venvPython = getVenvPythonPath(getVenvPythonPathFolder());
    for (;;) {
        let devices = [];
        let scanFailed = false;
        try {
            const stdout = await new Promise((resolve, reject) => {
                execFile(venvPython, ['-m', 'mpremote', 'connect', 'list'],
                    { timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true, shell: false },
                    (error, output) => error ? reject(error) : resolve(output));
            });
            devices = parseOnboardingPorts(stdout);
        } catch (_) {
            scanFailed = true;
        }

        const options = devices.map(device => ({
            label: device.port, description: device.description,
            detail: 'Confirm this is the REPL/upload interface, not the debugger CDC.',
            device
        }));
        if (scanFailed) options.push({ label: 'Set up development environment', action: 'setup' });
        options.push({ label: 'Rescan connected devices', action: 'rescan' },
            { label: 'Continue offline', description: 'Create local project files without a board',
                detail: 'Connect a board later to run or debug. QEMU is disabled in 2.8.0 pending verified assets.', action: 'offline' });
        const selected = await vscode.window.showQuickPick(options, {
            title: 'Connect your board (USB)',
            placeHolder: scanFailed ? 'Device tools unavailable. Set up the environment or continue offline.'
                : devices.length ? 'Select the REPL/upload port; exact board is not verified.'
                    : 'No serial ports found. Connect a board and rescan, or continue offline.',
            ignoreFocusOut: true
        });
        if (!selected) return undefined;
        if (selected.device) return { port: selected.device.port, vidpid: selected.device.vidpid };
        if (selected.action === 'offline') return { port: null, vidpid: null };
        if (selected.action === 'setup') {
            try {
                await vscode.commands.executeCommand('micropython-ide.setupEnvironment');
            } catch (_) {
                // Setup reports the actual error; the user can retry or continue offline.
            }
        }
    }
}

/**
 * Ask the same interpreter configured for Pylance for its actual purelib.
 * A missing or broken environment must not prevent offline scaffolding.
 */
async function resolveSitePackages(venvPython) {
    try {
        const stdout = await new Promise((resolve, reject) => {
            execFile(venvPython, ['-I', '-c', 'import json, sysconfig; print(json.dumps(sysconfig.get_path("purelib")))'],
                { timeout: 5000, maxBuffer: 64 * 1024, windowsHide: true, shell: false },
                (error, output) => error ? reject(error) : resolve(output));
        });
        const directory = JSON.parse(stdout);
        if (typeof directory !== 'string' || !path.isAbsolute(directory)) return null;
        return (await fs.stat(directory)).isDirectory() ? directory : null;
    } catch (_) {
        // Setup/repair may be incomplete or the interpreter unavailable.
        return null;
    }
}

/**
 * Main entry point: create a new MicroPython project.
 * @param {vscode.ExtensionContext} context
 */
async function createNewProject(context, services = {}) {
    try {
        const config = await (services.selectProject || selectMcuAndBoard)();
        if (!config) return;
        if (resolveProjectDirectory(config.parentPath, config.projectName) !== config.projectDir) throw new Error('Invalid project directory.');

        if (config.projectExists) {
            vscode.window.showErrorMessage('Project folder already exists. Choose a new name or open the existing project.');
            return;
        }
        const workspacePath = path.join(config.parentPath, `${config.projectName}.code-workspace`);
        if (await fs.access(workspacePath).then(() => true, error => {
            if (error.code === 'ENOENT') return false;
            throw error;
        })) {
            vscode.window.showErrorMessage('Workspace file already exists. Choose a new project name.');
            return;
        }
        // Detect before creating files. Escape cancels; offline is explicit.
        const device = await (services.selectDevice || detectAndSelectDevice)();
        if (!device) return;

        // Exclusive creation prevents overwriting existing projects.
        await fs.mkdir(config.projectDir);
        await fs.mkdir(config.deviceCodeDir, { recursive: true });
        await fs.mkdir(config.settingsDir, { recursive: true });

        const isCircuitPython = config.progLanguage === 'CircuitPython';

        // Get virtual environment paths
        const venvFolder = (services.getVenvPythonPathFolder || getVenvPythonPathFolder)();
        const venvPython = getVenvPythonPath(venvFolder);

        // For CircuitPython: find the device drive (has boot_out.txt in root)
        // and point deviceCodeDir there instead of creating a local main/ folder
        let cpDrive = null;
        if (isCircuitPython) {
            cpDrive = device.port ? await (services.findDrive || findCircuitPythonDrive)() : null;
            if (cpDrive) {
                const choice = await vscode.window.showWarningMessage(
                    'A CircuitPython-like drive was detected. Create a local project or use the displayed drive only if it is your intended board.',
                    { modal: true, detail: cpDrive },
                    'Create Local Project', 'Use Detected Drive'
                );
                if (choice !== 'Use Detected Drive') cpDrive = null;
            }
            if (cpDrive) {
                const existing = (await Promise.all(['code.py', '.mcu'].map(name =>
                    fs.access(path.join(cpDrive, name)).then(() => true, error => {
                        if (error.code === 'ENOENT') return false;
                        throw error;
                    })))).some(Boolean);
                if (existing) {
                    vscode.window.showWarningMessage('Device already contains code.py or .mcu. Creating a local project instead; device files are preserved.');
                    cpDrive = null;
                }
            }
            if (cpDrive) {
                config.deviceCodeDir = cpDrive;
                // Create lib folder (ignore error if it exists or drive is locked)
                await fs.mkdir(path.join(cpDrive, 'lib'), { recursive: true }).catch(() => { });
                // Write code.py directly to the device drive
                await fs.writeFile(
                    path.join(cpDrive, 'code.py'),
                    `# CircuitPython Project: ${config.projectName}\n` +
                    `# Target: ${config.selectedMcuTarget}\n\n` +
                    `import board\n\n` +
                    `print("Hello from ${config.projectName}!")\n`,
                    { flag: 'wx' }
                );
            } else {
                // Device not connected — create local folder as fallback
                await fs.mkdir(config.deviceCodeDir, { recursive: true });
                await fs.mkdir(path.join(config.deviceCodeDir, 'lib'), { recursive: true });
                await fs.writeFile(
                    path.join(config.deviceCodeDir, 'code.py'),
                    `# CircuitPython Project: ${config.projectName}\n` +
                    `# Target: ${config.selectedMcuTarget}\n\n` +
                    `import board\n\n` +
                    `print("Hello from ${config.projectName}!")\n`
                );
                vscode.window.showWarningMessage(
                    'CircuitPython project created locally. Connect the intended board before syncing files.'
                );
            }
        } else {
            // MicroPython: create local main/ folder as usual
            await fs.mkdir(config.deviceCodeDir, { recursive: true });
            // Create lib folder inside main/ for MicroPython packages
            await fs.mkdir(path.join(config.deviceCodeDir, 'lib'), { recursive: true });
            await fs.writeFile(
                path.join(config.deviceCodeDir, 'main.py'),
                `# MicroPython Project: ${config.projectName}\n` +
                `# Target: ${config.selectedMcuTarget}\n\n` +
                `print("Hello from ${config.projectName}!")\n`
            );
        }

        // Create .mcu config file
        await fs.writeFile(
            path.join(config.deviceCodeDir, '.mcu'),
            config.selectedMcuTarget,
            { encoding: 'utf8', flag: 'wx' }
        );

        // Create pylint configuration
        const pylintrc = [
            '# Pylint Configuration for MicroPython Project',
            '[MESSAGES CONTROL]',
            'disable=E0401,W0511,W0718,I1101,C0301,E1101,C0116',
            '',
            '[DESIGN]',
            'max-args=10',
            'max-locals=15',
            'max-returns=5',
            'max-statements=50',
            'max-line-length=120',
            '',
            '[FORMAT]',
            "indent-string='    '",
            '',
            '[REPORTS]',
            'output-format=text',
            'reports=no'
        ].join('\n');
        await fs.writeFile(path.join(config.projectDir, '.pylintrc'), pylintrc);

        const now = new Date().toISOString();

        // Create device.cfg
        const deviceCfgContent = [
            '[device]',
            `port = ${device.port || 'NOT_SET'}`,
            `mcu = ${config.selectedMcuTarget}`,
            `sync_folder = device_code`,
            `root_folder = ${config.projectName}`,
            `project_created = ${now}`,
            `last_sync = ${now}`,
            `device_firmware = ${config.progLanguage}`,
            `deviceId = ${device.vidpid || 'undefined'}`,
            '',
            '[filePath]',
            `projectDir = "${config.parentPath}"`,
            `ProjectFolder = "${config.projectDir}"`,
            `deviceCodeDir = "${config.deviceCodeDir}"`,
            `virtualEnv = "${venvFolder}"`,
            `virtualPython = "${venvPython}"`
        ].join('\n');
        await fs.writeFile(path.join(config.projectDir, 'device.cfg'), deviceCfgContent, 'utf8');
        // Keep project-local paths, device IDs and any legacy credentials out of
        // source control. Never overwrite a user's existing ignore rules.
        const ignoreRules = [
            '# Local board configuration may contain sensitive connection metadata.',
            'device.cfg',
            'settings.toml',
            '**/settings.toml',
            'secrets.py',
            'wifi_secrets.py',
            'webrepl_cfg.py',
            'credentials.json',
            'credentials.toml',
            '.env',
            '.env.*',
            '!.env.example',
            '!.env.sample',
            '!.env.template',
            '*.key',
            '*.pem',
            '*.p12',
            '*.pfx',
            'id_rsa',
            'id_ed25519',
            '.venv/',
            '__pycache__/',
            '*.pyc',
            '.mps-*.tmp',
            ''
        ].join('\n');
        try {
            await fs.writeFile(path.join(config.projectDir, '.gitignore'), ignoreRules, { flag: 'wx' });
        } catch (ignoreError) {
            if (ignoreError.code !== 'EEXIST') throw ignoreError;
        }


        // Never guess the Python minor version or platform's install scheme.
        const sitePackagesPath = await resolveSitePackages(venvPython);

        // Determine specific stubs for this board
        const stubPackage = getStubPackageForBoard(config.selectedMcuTarget, config.selectedMcuFamily, isCircuitPython);
        const stubsDir = path.join(getMicropythonStudioPath(), 'stubs', stubPackage);
        const extraPaths = [stubsDir];
        if (stubPackage === 'xbee-stubs') extraPaths.push(path.join(stubsDir, 'common'));
        if (sitePackagesPath) extraPaths.push(sitePackagesPath);

        // Quietly install the stubs in the background if they don't exist
        const installMissingStubs = () => fs.access(stubsDir).catch(async () => {
            try {
                const dummyChannel = { appendLine: () => { }, append: () => { } };
                if (stubPackage === 'xbee-stubs') {
                    const scriptPath = path.join(__dirname, '..', 'scripts', 'fetch_xbee_stubs.py');
                    await runCommand(dummyChannel, venvPython, [scriptPath, stubsDir], getMicropythonStudioPath());
                } else {
                    await runCommand(dummyChannel, venvPython, ['-m', 'pip', 'install', '--target', stubsDir, stubPackage], getMicropythonStudioPath());
                }
            } catch (err) {
                console.error(`Failed to install stubs ${stubPackage}:`, err);
            }
        });

        if (services.installStubs) await services.installStubs(stubPackage, stubsDir);
        else void installMissingStubs();

        // Create VS Code settings.json
        const settings = {
            'files.associations': {
                '*.mpy': 'python',
                '*.my': 'python'
            },
            'micropython-ide.deviceCodePath': 'device_code',
            'micropython-ide.targetMCU': config.selectedMcuTarget,
            'python.languageServer': 'Pylance',
            'python.analysis.typeCheckingMode': 'basic',
            // Point Pylance at the board-specific stubs folder
            'python.analysis.extraPaths': extraPaths,
            'python.autoComplete.extraPaths': extraPaths,
            'python.defaultInterpreterPath': venvPython,
            'python.analysis.useLibraryCodeForTypes': true,
            'python.analysis.diagnosticSeverityOverrides': {
                'reportMissingModuleSource': 'none',
                'reportMissingModuleStubs': 'none'
            },
            'files.exclude': {
                '**/__pycache__': true,
                '**/.mypy_cache': true
            }
        };
        await fs.writeFile(
            path.join(config.settingsDir, 'settings.json'),
            JSON.stringify(settings, null, 2)
        );

        // MicroPython's native debug adapter must be visible in VS Code Run
        // and Debug rather than leaving users with only the generic Python
        // (desktop) configurations. It is an ATTACH workflow: the user runs
        // MicroPython code on the REPL after breakpoints are installed.
        if (!isCircuitPython) {
            const nativeLaunch = {
                version: '0.2.0',
                configurations: [{
                    type: 'micropython-studio',
                    request: 'attach',
                    name: 'MicroPython Studio: Attach to hardware',
                    replPort: '',
                    debugPort: ''
                }]
            };
            await fs.writeFile(
                path.join(config.settingsDir, 'launch.json'),
                JSON.stringify(nativeLaunch, null, 2) + '\n',
                { encoding: 'utf8', flag: 'wx' }
            );
        }

        // Create .code-workspace file
        const studioLabel = isCircuitPython ? 'CircuitPython' : 'MicroPython';
        const workspaceFolders = [
            {
                path: config.projectName,
                name: `📁 ${config.projectName} (${studioLabel})`
            }
        ];
        const workspaceContent = {
            folders: workspaceFolders,
            settings: {
                'micropythonStudio.project': true,
                'micropythonStudio.targetMCU': config.selectedMcuTarget,
                'micropythonStudio.language': config.progLanguage
            }
        };
        await fs.writeFile(workspacePath, JSON.stringify(workspaceContent, null, 2), { flag: 'wx' });

        // Store device selection in global state
        if (device.port) {
            context.globalState.update('selectedMicroPythonDevice', device.port);
        }

        // Open the workspace
        if (services.openWorkspace) await services.openWorkspace(workspacePath);
        else await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(workspacePath), true);
        vscode.window.showInformationMessage(`${config.progLanguage} project "${config.projectName}" created successfully!` +
            (device.port ? '' : ' Local files only; connect a board to run or debug.') +
            (sitePackagesPath ? '' : ' Run Setup Development Environment (CPython 3.10+ with venv) if Python tools are unavailable.'));
        return true;

    } catch (error) {
        vscode.window.showErrorMessage(`Failed to create project: ${error.message}`);
        console.error('Project creation error:', error);
    }
}

module.exports = { createNewProject, buildProjectConfig, getStubPackageForBoard, resolveSitePackages };