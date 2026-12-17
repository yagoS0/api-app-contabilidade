export function emailIntegralmenteAceito(receipt, to) {
  if (typeof receipt?.id === 'string' && receipt.id.trim()) return true;
  const address = value => String(typeof value === 'object' ? value?.address || '' : value || '').trim().toLowerCase();
  const requested = (Array.isArray(to) ? to : String(to || '').split(',')).map(address).filter(Boolean);
  const accepted = new Set((receipt?.accepted || []).map(address));
  return typeof receipt?.messageId === 'string' && Boolean(receipt.messageId.trim()) && requested.length > 0
    && requested.every(value=>accepted.has(value)) && !receipt?.rejected?.length;
}
export function exigirAceiteIntegralEmail(receipt,to) {
  if (!emailIntegralmenteAceito(receipt,to)) throw Object.assign(new Error('Resultado de envio inconclusivo. Confira o aceite dos destinatários antes de repetir.'),{code:'ENVIO_RESULTADO_INCERTO'});
}
