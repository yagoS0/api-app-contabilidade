-- Additive local reconciliation port; no activation, grants or historical rewrite.
-- Rollback: stop callers; preserve terminal sends, encrypted proof and audit trail.
BEGIN;
CREATE FUNCTION public.sn_rejeitar_despacho(p_portal text,p_autor text,p_pa date,p_chave text,
 p_calculo text,p_comando text,p_cnpj text,p_protegido text,p_prova text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE ctx record; e public.sn_envio; c public.sn_composicao; v public.sn_vinculo;
 o public.sn_obrigacao; cid uuid:=gen_random_uuid();
BEGIN
 SELECT * INTO STRICT ctx FROM public.sn_contexto(p_portal,p_autor,p_pa);
 IF ctx.org_id::text IS DISTINCT FROM current_setting('altan.org_id',true)
  OR ctx.papel<>'MATRIZ' OR NOT public.sn_acesso_carteira(ctx.org_id,ctx.carteira_id,true)
  OR p_protegido IS NULL OR p_protegido !~ '^(kms-v1|v1):'
  OR p_prova IS NULL OR p_prova !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'SN_PROVA_OFICIAL_AUSENTE'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sn_arbitro:'||ctx.identidade_fiscal,0));
 SELECT * INTO STRICT e FROM public.sn_envio WHERE org_id=ctx.org_id
  AND carteira_id=ctx.carteira_id AND chave=p_chave AND pa=p_pa FOR UPDATE;
 SELECT * INTO STRICT c FROM public.sn_composicao WHERE id=e.composicao_id
  AND org_id=ctx.org_id AND carteira_id=ctx.carteira_id AND pa=p_pa;
 SELECT * INTO STRICT v FROM public.sn_vinculo WHERE id=c.matriz_id;
 IF e.comando_fs12_id IS DISTINCT FROM p_comando OR c.manifesto->>'calculoId' IS DISTINCT FROM p_calculo
  OR v.id<>ctx.vinculo_id OR v.cnpj_completo IS DISTINCT FROM p_cnpj
  OR e.identidade_fiscal IS DISTINCT FROM ctx.identidade_fiscal THEN RAISE EXCEPTION 'SN_PROVA_DIVERGENTE'; END IF;
 IF p_comando IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.fs12_comandos f
  WHERE f.id=p_comando AND f."portalClientId"=p_portal AND f."companyId"=v.empresa_id
   AND f.cnpj=p_cnpj AND f.competencia=to_char(p_pa,'YYYY-MM')
   AND f.intencao=CASE e.tipo WHEN 'ORIGINAL' THEN 'TRANSMITIR' ELSE 'RETIFICAR' END
   AND f.esperado->'preparacao'->>'calculoId'=p_calculo) THEN RAISE EXCEPTION 'SN_COMANDO_FS12_INCOMPATIVEL'; END IF;
 IF e.estado='REJEITADO' THEN
  IF e.prova_conciliacao IS DISTINCT FROM p_prova THEN RAISE EXCEPTION 'SN_PROVA_DIVERGENTE'; END IF;
  RETURN; -- Historical replay must not release a newer reservation.
 END IF;
 IF e.estado NOT IN ('ENVIADO','INCERTO') THEN RAISE EXCEPTION 'SN_TRANSICAO_SEM_PROVA'; END IF;
 SELECT * INTO STRICT o FROM public.sn_obrigacao WHERE id=e.obrigacao_id FOR UPDATE;
 IF o.sequencia_confirmada+1<>e.sequencia_alvo OR o.estado_reserva IS DISTINCT FROM e.estado
  OR EXISTS (SELECT 1 FROM public.sn_envio x WHERE x.obrigacao_id=o.id AND x.id<>e.id
    AND x.estado IN ('RESERVADO','ENVIADO','INCERTO')) THEN RAISE EXCEPTION 'SN_SEQUENCIA_INVALIDA'; END IF;
 -- Existing arbiter, audit and deferred consistency triggers remain authoritative.
 UPDATE public.sn_envio SET estado='REJEITADO',prova_conciliacao=p_prova,
  recibo_tecnico=coalesce(recibo_tecnico,'{}'::jsonb)||jsonb_build_object('rejeicaoProtegida',p_protegido),
  versao=versao+1,autor_id=p_autor,correlacao=cid,hash_fonte=p_prova WHERE id=e.id;
 UPDATE public.sn_obrigacao SET estado_reserva='LIVRE',versao=versao+1,
  autor_id=p_autor,correlacao=cid,hash_fonte=p_prova WHERE id=o.id;
END $$;
REVOKE ALL ON FUNCTION public.sn_rejeitar_despacho(text,text,date,text,text,text,text,text,text) FROM PUBLIC;
COMMIT;
