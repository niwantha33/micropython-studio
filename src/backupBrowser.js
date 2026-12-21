'use strict';

const vscode = require('vscode');
const path = require('path');
const { randomBytes } = require('crypto');
const { listBackups, loadBackup, compareBackups, metadata, textContent, previewPair } = require('./backupBrowserCore');
const { exportBackup } = require('./firmwareBackup');

const SCHEME='mps-backup-preview';
const MAX_OPEN=32;
const icons={added:'$(diff-added)',removed:'$(diff-removed)',changed:'$(diff-modified)',unchanged:'$(check)'};

function registerBackupBrowser(context, { restore, getRoot = () => path.join(context.globalStorageUri.fsPath,'firmware-backups') } = {}) {
    const documents=new Map();
    let disposed=false,busy=false;

    function guard() {
        if (disposed) throw new Error('Backup browser is closed');
        if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace before viewing private backups');
    }
    function virtual(name, text) {
        if (documents.size>=MAX_OPEN) throw new Error('Close older backup preview tabs first');
        const uri=vscode.Uri.from({scheme:SCHEME,authority:randomBytes(16).toString('hex'),path:'/'+name});
        documents.set(uri.toString(),text);
        return uri;
    }
    function releaseUnused(uris) {
        for (const uri of uris) {
            if (!vscode.workspace.textDocuments.some(doc=>doc.uri.toString()===uri.toString())) {
                documents.delete(uri.toString());
            }
        }
    }
    async function inspect(name,text) {
        guard();
        const uri=virtual(name,text);
        try {
            const doc=await vscode.workspace.openTextDocument(uri);
            await vscode.window.showTextDocument(doc,{preview:false});
        } catch (error) {
            releaseUnused([uri]);
            throw error;
        }
    }
    function item(summary) {
        return {label:'$(archive) '+summary.board+' · '+summary.createdAt,
            description:summary.files+' files · '+summary.bytes+' bytes',
            detail:summary.id+' · '+summary.directories+' directories · MCU '+summary.deviceId.slice(0,12),
            summary};
    }
    async function chooseSnapshot(records,placeholder) {
        guard();
        const selected=await vscode.window.showQuickPick(records.map(item),{
            placeHolder:placeholder,matchOnDescription:true,matchOnDetail:true
        });
        guard();
        return selected?.summary;
    }
    async function consentToView() {
        const answer=await vscode.window.showWarningMessage(
            'Backup files may contain private source code and credentials. Show read-only local contents in VS Code?',
            {modal:true},'Show Private Contents');
        guard();
        return answer==='Show Private Contents';
    }
    async function exportAll(record) {
        const answer=await vscode.window.showWarningMessage(
            'Export this verified snapshot into a new local folder? Exported files are not encrypted. Choose a private location outside Git.',
            {modal:true},'Export Backup');
        guard();
        if (answer!=='Export Backup') return;
        const dest=await vscode.window.showOpenDialog({canSelectFolders:true,canSelectFiles:false,
            canSelectMany:false,openLabel:'Export to new subfolder'});
        guard();
        if (!dest?.length) return;
        if (dest[0].scheme!=='file') throw new Error('Choose a local filesystem directory');
        const folder=await exportBackup(record,dest[0].fsPath);
        const choice=await vscode.window.showInformationMessage('Verified backup exported into a new folder.','Open Export Folder');
        if (choice==='Open Export Folder') {
            guard();
            await vscode.commands.executeCommand('revealFileInOS',vscode.Uri.file(folder));
        }
    }
    async function browse(record) {
        guard();
        const files=record.entries.map(entry=>({
            label:(entry.type==='directory'?'$(folder) ':'$(file) ')+entry.path,
            description:entry.type==='directory'?'Directory':entry.size+' bytes',
            detail:entry.type==='file'?'SHA-256: '+entry.sha256:undefined,entry
        }));
        if (!files.length) {
            void vscode.window.showInformationMessage('The verified snapshot contains no entries.');
            return;
        }
        const selected=await vscode.window.showQuickPick(files,{
            placeHolder:'Browse verified snapshot — select an entry to inspect',
            matchOnDescription:true,matchOnDetail:true
        });
        guard();
        if (!selected) return;
        const entry=selected.entry;
        const text=textContent(entry);
        if (text===null) {
            await inspect('entry-metadata.txt',entry.path+'\n'+metadata(entry)+
                (entry.type==='file'?'\nBinary, non-UTF-8 or larger than 128 KiB; content preview unavailable.':''));
            return;
        }
        const choice=await vscode.window.showQuickPick([
            {label:'Show metadata',action:'metadata'},
            {label:'Preview text (read-only)',action:'text'}
        ],{placeHolder:entry.path});
        guard();
        if (choice?.action==='metadata') await inspect('entry-metadata.txt',entry.path+'\n'+metadata(entry));
        if (choice?.action==='text' && await consentToView()) await inspect(path.posix.basename(entry.path),text);
    }
    async function compare(root, first, second) {
        const before=await loadBackup(root,first.id,first.digest);
        guard();
        const after=await loadBackup(root,second.id,second.digest);
        guard();
        const {rows,counts}=compareBackups(before,after);
        const summary=counts.added+' added · '+counts.removed+' removed · '+counts.changed+' changed · '+counts.unchanged+' unchanged';
        if (!rows.length) {
            void vscode.window.showInformationMessage('Both snapshots are empty; no differences.');
            return;
        }
        const filter=await vscode.window.showQuickPick([
            {label:'Show differences only',value:false},
            {label:'Show all entries',value:true}
        ],{placeHolder:summary+' (first → second)'});
        guard();
        if (!filter) return;
        const visible=rows.filter(row=>filter.value||row.status!=='unchanged');
        if (!visible.length) {
            void vscode.window.showInformationMessage('Snapshots are identical by path, type and SHA-256.');
            return;
        }
        const selected=await vscode.window.showQuickPick(visible.map(row=>({
            label:icons[row.status]+' '+row.path,description:row.status.toUpperCase(),
            detail:(row.before?row.before.type:'missing')+' → '+(row.after?row.after.type:'missing'),row
        })),{placeHolder:summary+' — select an entry for read-only diff',matchOnDescription:true,matchOnDetail:true});
        guard();
        if (!selected) return;
        const row=selected.row,pair=previewPair(row);
        if (pair.kind==='text' && !await consentToView()) return;
        guard();
        if (documents.size+2>MAX_OPEN) throw new Error('Close older backup preview tabs first');
        const name=pair.kind==='text'?path.posix.basename(row.path):'entry-metadata.txt';
        const left=virtual(name,pair.left),right=virtual(name,pair.right);
        try {
            const title='Backup '+first.id+' → '+second.id+' · '+row.path+' ('+row.status+', '+pair.kind+')';
            await vscode.commands.executeCommand('vscode.diff',left,right,title,{preview:false});
            if (pair.kind==='metadata') {
                void vscode.window.showInformationMessage('Binary, large or directory entry: comparing metadata and SHA-256 only.');
            } else if (row.before===null || row.after===null) {
                void vscode.window.showInformationMessage('A missing file is represented by an empty pane; see the added/removed status.');
            } else if (row.status==='changed') {
                void vscode.window.showInformationMessage('File bytes differ; encoding and line endings may not be visually distinguishable.');
            }
        } catch (error) {
            releaseUnused([left,right]);
            throw error;
        }
    }
    async function open() {
        if (busy) return;
        busy=true;
        try {
            guard();
            const root=getRoot();
            const inventory=await vscode.window.withProgress({
                location:vscode.ProgressLocation.Notification,title:'Verifying local MCU backup history',cancellable:true
            },(_progress,token)=>listBackups(root,()=>{
                guard();
                if (token.isCancellationRequested) throw new Error('Backup browsing cancelled');
            }));
            guard();
            if (inventory.invalid||inventory.incomplete||inventory.omitted) {
                void vscode.window.showWarningMessage('Backup browser excluded '+inventory.invalid+' invalid, '+
                    inventory.incomplete+' incomplete and '+inventory.omitted+' over-limit folder(s). Inspect storage manually.');
            }
            if (!inventory.records.length) {
                const choice=await vscode.window.showInformationMessage('No verified full MCU snapshots. Create a full filesystem backup first.','Create Backup');
                if (choice==='Create Backup') {
                    guard();
                    await vscode.commands.executeCommand('micropython-ide.backupMcuFilesystem');
                }
                return;
            }
            const first=await chooseSnapshot(inventory.records,'Select a verified MCU snapshot');
            if (!first) return;
            const actions=[
                {label:'$(list-tree) Browse files and folders',value:'browse'},
                {label:'$(diff) Compare with another snapshot',value:'compare'},
                {label:'$(desktop-download) Export entire snapshot locally',value:'export'},
                {label:'$(folder-opened) Reveal backup.json',value:'folder'}
            ];
            if (typeof restore==='function') actions.push(
                {label:'$(history) Restore selected files to original MCU',value:'restore-selective'},
                {label:'$(warning) Restore full snapshot to original MCU (preserve extras)',value:'restore-full'});
            const action=await vscode.window.showQuickPick(actions,{placeHolder:first.board+' · '+first.createdAt});
            guard();
            if (!action) return;
            if (action.value==='compare') {
                const same=inventory.records.filter(r=>r.id!==first.id&&r.deviceId===first.deviceId&&r.board===first.board);
                if (!same.length) {
                    void vscode.window.showInformationMessage('Create another snapshot from the same MCU to compare.');
                    return;
                }
                const second=await chooseSnapshot(same,'Select second snapshot — changes are first → second');
                if (second) await compare(root,first,second);
                return;
            }
            if (action.value==='restore-selective'||action.value==='restore-full') {
                await restore(first,action.value==='restore-full'?'full':'selective',root);
                return;
            }
            const record=await loadBackup(root,first.id,first.digest);
            guard();
            if (action.value==='browse') await browse(record);
            if (action.value==='export') await exportAll(record);
            if (action.value==='folder') await vscode.commands.executeCommand(
                'revealFileInOS',vscode.Uri.file(path.join(root,first.id,'backup.json')));
        } catch (error) {
            // Avoid surfacing filesystem paths, JSON data or credentials in logs/errors.
            if (!disposed) void vscode.window.showErrorMessage('MCU Backup Browser: '+(
                ['Backup browsing cancelled','Backup changed; refresh the browser','Close older backup preview tabs first',
                 'Trust this workspace before viewing private backups','Choose a local filesystem directory'].includes(error.message)?
                    error.message:'Operation failed; check backup integrity and local storage permissions.'));
        } finally {busy=false;}
    }
    context.subscriptions.push(
        vscode.workspace.registerTextDocumentContentProvider(SCHEME,{
            provideTextDocumentContent(uri) {
                guard();
                if (!documents.has(uri.toString())) throw new Error('Backup preview expired');
                return documents.get(uri.toString());
            }
        }),
        vscode.workspace.onDidCloseTextDocument(doc=>{
            if (doc.uri.scheme===SCHEME) documents.delete(doc.uri.toString());
        }),
        new vscode.Disposable(()=>{disposed=true;documents.clear();}),
        vscode.commands.registerCommand('micropython-ide.browseMcuFilesystemBackups',open)
    );
}

module.exports={registerBackupBrowser};
