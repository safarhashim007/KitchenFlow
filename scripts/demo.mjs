import {mkdirSync} from 'node:fs';
mkdirSync('demo-data',{recursive:true});
process.env.KOT_DB='demo-data/demo.sqlite';process.env.KOT_BACKUPS='demo-data/backups';process.env.KOT_DEMO='1';process.env.KOT_BILLING='1';
const {handleRequest}=await import('../server.mjs');
const {createServer}=await import('node:http');
createServer(handleRequest).listen(Number(process.env.PORT||8080),'127.0.0.1',()=>console.log('KitchenFlow demo: http://localhost:'+(process.env.PORT||8080)+' — create your administrator on first launch'));
