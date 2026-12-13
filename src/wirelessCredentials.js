'use strict';

// Host-memory bindings only. Endpoint strings contain no credentials.
// Separate project configurations must never silently replace each other's
// credentials for the same address. Reopen the window to change ownership.
const path=require('path');
const bindings=new Map();
const revocationListeners=new Set();
function revokeHost(host){
    const prior=bindings.get(host);
    if(!prior)return;
    prior.password='';
    for(const listener of revocationListeners){try{listener(host);}catch(_){}}
}
function onRevoked(listener){revocationListeners.add(listener);return ()=>revocationListeners.delete(listener);}
const ENV_HOST='MPS_WEBREPL_HOST';
const ENV_SECRET='MPS_WEBREPL_SECRET';
function hostOf(port){
    const match=typeof port==='string'&&/^ws:([a-z0-9.-]{1,253})$/i.exec(port);
    if(!match||match[1].startsWith('.')||match[1].endsWith('.')||match[1].includes('..'))return null;
    return match[1].toLowerCase();
}
function bindEndpoint(configPath,ip,password){
    const host=hostOf('ws:'+ip);
    if(!host||typeof password!=='string'||!password||password.length>128||/[\x00-\x1f\x7f]/.test(password))
        throw Error('Invalid WebREPL address or credential. Reconfigure Wi-Fi Manager.');
    const owner=path.resolve(configPath);
    const prior=bindings.get(host);
    if(prior&&prior.owner!==owner)throw Error('WebREPL address belongs to another project in this window. Close the window before changing projects.');
    if(prior&&prior.password&&prior.password!==password)revokeHost(host);
    for(const [other,binding] of bindings)if(other!==host&&binding.owner===owner&&binding.password)revokeHost(other);
    bindings.set(host,{owner,password});
    return 'ws:'+host;
}
function lookupEndpoint(port){
    const host=hostOf(port);
    const binding=host&&bindings.get(host);
    if(!binding?.password)return null;
    return {ip:host,password:binding.password};
}
function revokeProject(configPath){
    const owner=path.resolve(configPath);
    for(const [host,binding] of bindings)if(binding.owner===owner)revokeHost(host);
}
function clearBindings(){for(const host of bindings.keys())revokeHost(host);bindings.clear();}
function backendCredentialOptions(args,options={}){
    const env={...(options.env||process.env)};
    delete env[ENV_HOST];delete env[ENV_SECRET];
    // Match the supported backend argv contract exactly. Argparse also
    // accepts repeated flags and --port=value; ambiguous forms must not
    // bypass the credential/serial handoff boundary.
    const flags=args.filter(arg=>typeof arg==='string'&&(arg==='--port'||arg.startsWith('--port=')));
    if(flags.length>1||flags.some(arg=>arg!=='--port'))
        throw Error('Ambiguous backend port arguments; use one explicit --port value.');
    const i=args.indexOf('--port');
    const port=i>=0?args[i+1]:null;
    if(i>=0&&(typeof port!=='string'||!port||port.startsWith('--')))
        throw Error('Missing backend port value.');
    if(typeof port==='string'&&/^wss?:/i.test(port)){
        const credential=lookupEndpoint(port);
        if(!credential)throw Error('WebREPL credential unavailable or legacy connection string rejected. Refresh the selected device.');
        env[ENV_HOST]=credential.ip;
        env[ENV_SECRET]=credential.password;
    }
    return {...options,env};
}
module.exports={bindEndpoint,lookupEndpoint,revokeProject,clearBindings,backendCredentialOptions,hostOf,onRevoked};
