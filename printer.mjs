// ESC/POS: initialize, printable ASCII, feed six lines, then cut.
export function encodeTicket(text) {
 return Buffer.concat([Buffer.from([27,64]), Buffer.from(text.replace(/[^\x20-\x7e\n]/g,'?'),'ascii'), Buffer.from([10,10,10,10,10,10,29,86,0])]);
}

import { createConnection } from 'node:net';
// Socket completion is transport acknowledgement only, never paper confirmation.
export function transmit(printer, bytes, timeout=4000) {
 return new Promise((resolve,reject)=>{
  let connected=false;
  const socket=createConnection({host:printer.host,port:printer.port});
  const deadline=setTimeout(()=>socket.destroy(new Error('Printer timeout')),timeout);
  socket.once('connect',()=>{connected=true;socket.end(bytes);});
  socket.once('error',error=>{clearTimeout(deadline);error.connected=connected;reject(error);});
  socket.once('close',hadError=>{clearTimeout(deadline);if(!hadError)resolve();});
 });
}
