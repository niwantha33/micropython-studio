'use strict';

// Publisher preflight. --remote downloads the exact public Git feed used by
// Studio and validates every image, including disabled campaign examples.
// Studio itself downloads only the selected, consented announcement image.
const fs = require('node:fs');
const path = require('node:path');
const feed = require('../src/announcementFeed');
const root = path.resolve(__dirname, '../publish/announcements');
async function main() {
    const remote = process.argv.includes('--remote');
    const items = remote ? await feed.fetchFeed() : feed.parseFeed(fs.readFileSync(path.join(root,'manifest.json')));
    for (const item of items) {
        if (item.image) {
            if (remote) await feed.fetchImage(item.image);
            else {
                const image = path.join(root,item.image.file);
                if (!fs.lstatSync(image).isFile() || !fs.realpathSync(image).startsWith(fs.realpathSync(root)+path.sep))
                    throw Error('Image not a regular publish-folder file');
                feed.imageData(item.image,fs.readFileSync(image));
            }
        }
        console.log('PASS:', item.id, item.kind, item.image ? 'verified image' : 'text', item.enabled ? 'enabled' : 'disabled');
    }
    console.log('PASS:', remote ? 'public GitHub announcement feed' : 'local publish folder', items.length, 'entries');
}
main().catch(error => {console.error('Announcement validation FAIL:',error.message);process.exitCode=1;});
