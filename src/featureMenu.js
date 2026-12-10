'use strict';

const vscode = require('vscode');
const manifest = require('../package.json');
const { prefix, groups, groupIcons, contextual, buildCatalog, quickCatalog } = require('./featureMenuModel');

function registerFeatureMenu(context) {
    const entries = buildCatalog(manifest.contributes.commands);
    const quick = quickCatalog(entries);
    const byId = new Map(entries.map(entry => [entry.id, entry]));

    function iconFor(entry) {
        if (entry.quickIcon) return new vscode.ThemeIcon(entry.quickIcon);
        const match = typeof entry.icon === 'string' && /^\$\(([\w-]+)\)$/.exec(entry.icon);
        return new vscode.ThemeIcon(match ? match[1] : 'symbol-event');
    }
    function itemFor(entry, quickItem = false) {
        const item = new vscode.TreeItem(entry.title, vscode.TreeItemCollapsibleState.None);
        item.id = (quickItem ? 'quick:' : 'feature:') + entry.id;
        item.iconPath = iconFor(entry);
        item.description = entry.scope || undefined;
        item.tooltip = entry.hint;
        item.command = { command: entry.target, title: entry.title, arguments: [] };
        item.accessibilityInformation = { label: entry.title + (entry.scope ? ', ' + entry.scope : '') };
        return item;
    }
    const featureProvider = {
        getChildren(node) {
            if (!node) return Object.keys(groups).map(group => ({ group }));
            return node.group ? groups[node.group].map(id => ({ id })) : [];
        },
        getTreeItem(node) {
            if (!node.group) return itemFor(byId.get(node.id));
            const item = new vscode.TreeItem(node.group, vscode.TreeItemCollapsibleState.Collapsed);
            item.id = 'heading:' + node.group;
            item.iconPath = new vscode.ThemeIcon(groupIcons[node.group]);
            item.description = String(groups[node.group].length);
            item.tooltip = node.group + ' — ' + groups[node.group].length + ' actions';
            return item;
        }
    };
    const quickProvider = {
        getChildren(node) { return node ? [] : quick; },
        getTreeItem(entry) { return itemFor(entry, true); }
    };
    async function search() {
        const items = [];
        for (const [group] of Object.entries(groups)) {
            items.push({ label: group, kind: vscode.QuickPickItemKind.Separator });
            for (const entry of entries.filter(value => value.group === group)) {
                items.push({ label: entry.title, description: group + (entry.scope ? ' · ' + entry.scope : ''),
                    detail: entry.scope ? entry.hint : entry.id, entry });
            }
        }
        const picked = await vscode.window.showQuickPick(items, {
            placeHolder: 'Search MicroPython Studio features',
            matchOnDescription: true, matchOnDetail: true
        });
        if (!picked?.entry) return;
        if (picked.entry.id === 'searchStudioFeatures') return;
        if (picked.entry.scope) void vscode.window.showInformationMessage(picked.entry.hint);
        await vscode.commands.executeCommand(picked.entry.target);
    }
    context.subscriptions.push(
        vscode.window.registerTreeDataProvider('micropython-ide-feature-menu', featureProvider),
        vscode.window.registerTreeDataProvider('micropython-ide-quick-actions', quickProvider),
        vscode.commands.registerCommand(prefix + 'searchStudioFeatures', search),
        vscode.commands.registerCommand(prefix + 'quickRun', () => vscode.commands.executeCommand(prefix + 'mountMainFolder')),
        vscode.commands.registerCommand(prefix + 'openStudioSettings', () =>
            vscode.commands.executeCommand('workbench.action.openSettings', '@ext:niwantha33.micropython-studio')),
        vscode.commands.registerCommand(prefix + 'openStudioHelp', () =>
            vscode.commands.executeCommand('vscode.open', vscode.Uri.joinPath(context.extensionUri, 'README.md')))
    );
}

module.exports = { groups, contextual, registerFeatureMenu };
