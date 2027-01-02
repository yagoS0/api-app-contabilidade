-- Additive dispatch ports. No grants, activation, backfill or changes to applied DDL.
-- Runtime EXECUTE must be provisioned separately after independent review.
-- Rollback: stop the structured writer; retain all reservations and evidence.
BEGIN;

CREATE FUNCTION public.sn_reservar_despacho(p_portal text,p_autor text,p_pa date,
 p_calculo text,p_tipo text,p_chave text,p_hash text,p_comando text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE ctx record; c public.sn_composicao; m public.sn_mandato;
 o public.sn_obrigacao; e public.sn_envio; cid uuid:=gen_random_uuid(); mid uuid;
BEGIN
 SELECT * INTO STRICT ctx FROM public.sn_contexto(p_portal,p_autor,p_pa);
 IF ctx.org_id::text IS DISTINCT FROM current_setting('altan.org_id',true)
   OR ctx.papel<>'MATRIZ' OR NOT public.sn_acesso_carteira(ctx.org_id,ctx.carteira_id,true)
   OR nullif(btrim(p_calculo),'') IS NULL OR nullif(btrim(p_chave),'') IS NULL
   OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$'
   OR p_tipo IS NULL OR p_tipo NOT IN ('ORIGINAL','RETIFICADORA') THEN
  RAISE EXCEPTION 'SN_DESPACHO_INELEGIVEL';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sn_arbitro:'||ctx.identidade_fiscal,0));
 SELECT * INTO c FROM public.sn_composicao WHERE org_id=ctx.org_id
   AND carteira_id=ctx.carteira_id AND pa=p_pa ORDER BY rev DESC LIMIT 1 FOR SHARE;
 IF c.id IS NULL OR c.estado<>'FECHADA' OR c.matriz_id<>ctx.vinculo_id
   OR c.manifesto->>'calculoId' IS DISTINCT FROM p_calculo THEN RAISE EXCEPTION 'SN_REVISAO_OBSOLETA'; END IF;
 SELECT * INTO e FROM public.sn_envio WHERE org_id=ctx.org_id AND carteira_id=ctx.carteira_id AND chave=p_chave;
 IF FOUND THEN
  IF e.hash_payload IS DISTINCT FROM p_hash OR e.composicao_id<>c.id OR e.tipo<>p_tipo
    OR e.comando_fs12_id IS DISTINCT FROM p_comando THEN RAISE EXCEPTION 'SN_IDEMPOTENCIA_CONFLITANTE'; END IF;
  -- Replay is served by the existing response application, never by this send port.
  RAISE EXCEPTION 'SN_DESPACHO_JA_RESERVADO';
 END IF;
 SELECT * INTO STRICT m FROM public.sn_mandato WHERE org_id=ctx.org_id AND carteira_id=ctx.carteira_id
  AND identidade_fiscal=ctx.identidade_fiscal AND daterange(pa_inicio,pa_fim,'[)') @> p_pa
  AND tstzrange(exec_inicio,least(exec_fim,revogado_em),'[)') @> transaction_timestamp()
  AND (CASE p_tipo WHEN 'ORIGINAL' THEN 'TRANSMITIR' ELSE 'RETIFICAR' END)=ANY(acoes) FOR UPDATE;
 INSERT INTO public.sn_obrigacao(identidade_fiscal,pa,especie,autor_id,correlacao,hash_fonte)
 VALUES(ctx.identidade_fiscal,p_pa,'PGDAS_D',p_autor,cid,p_hash)
 ON CONFLICT(identidade_fiscal,pa,especie) DO NOTHING;
 SELECT * INTO STRICT o FROM public.sn_obrigacao WHERE identidade_fiscal=ctx.identidade_fiscal AND pa=p_pa AND especie='PGDAS_D' FOR UPDATE;
 IF o.estado_reserva<>'LIVRE' OR (p_tipo='ORIGINAL')<>(o.sequencia_confirmada=0) THEN RAISE EXCEPTION 'SN_OBRIGACAO_OCUPADA'; END IF;
 IF p_comando IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.fs12_comandos f
   WHERE f.id=p_comando AND f."portalClientId"=p_portal AND f.competencia=to_char(p_pa,'YYYY-MM')
     AND f.intencao=CASE p_tipo WHEN 'ORIGINAL' THEN 'TRANSMITIR' ELSE 'RETIFICAR' END
     AND f.esperado->'preparacao'->>'calculoId'=p_calculo) THEN RAISE EXCEPTION 'SN_COMANDO_FS12_INCOMPATIVEL'; END IF;
 INSERT INTO public.sn_envio(org_id,carteira_id,identidade_fiscal,especie,pa,obrigacao_id,mandato_id,
  composicao_id,comando_fs12_id,tipo,sequencia_alvo,chave,hash_payload,estado,autor_id,correlacao,hash_fonte)
 VALUES(ctx.org_id,ctx.carteira_id,ctx.identidade_fiscal,'PGDAS_D',p_pa,o.id,m.id,c.id,p_comando,
  p_tipo,o.sequencia_confirmada+1,p_chave,p_hash,'RESERVADO',p_autor,cid,p_hash) RETURNING id INTO mid;
 UPDATE public.sn_obrigacao SET estado_reserva='RESERVADO',versao=versao+1,autor_id=p_autor,
  correlacao=cid,hash_fonte=p_hash WHERE id=o.id;
 RETURN mid;
END $$;
REVOKE ALL ON FUNCTION public.sn_reservar_despacho(text,text,date,text,text,text,text,text) FROM PUBLIC;

CREATE FUNCTION public.sn_mudar_despacho(p_portal text,p_autor text,p_pa date,
 p_envio uuid,p_calculo text,p_hash text,p_estado text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE ctx record; e public.sn_envio; c public.sn_composicao; cid uuid:=gen_random_uuid();
BEGIN
 SELECT * INTO STRICT ctx FROM public.sn_contexto(p_portal,p_autor,p_pa);
 IF ctx.org_id::text IS DISTINCT FROM current_setting('altan.org_id',true)
  OR ctx.papel<>'MATRIZ' OR NOT public.sn_acesso_carteira(ctx.org_id,ctx.carteira_id,true)
  OR p_estado IS NULL OR p_estado NOT IN ('ENVIADO','INCERTO') THEN RAISE EXCEPTION 'SN_DESPACHO_INELEGIVEL'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sn_arbitro:'||ctx.identidade_fiscal,0));
 SELECT * INTO STRICT e FROM public.sn_envio WHERE id=p_envio AND org_id=ctx.org_id
  AND carteira_id=ctx.carteira_id AND pa=p_pa FOR UPDATE;
 IF e.hash_payload IS DISTINCT FROM p_hash THEN RAISE EXCEPTION 'SN_IDEMPOTENCIA_CONFLITANTE'; END IF;
 SELECT * INTO STRICT c FROM public.sn_composicao WHERE id=e.composicao_id;
 IF c.manifesto->>'calculoId' IS DISTINCT FROM p_calculo OR c.matriz_id<>ctx.vinculo_id THEN RAISE EXCEPTION 'SN_REVISAO_OBSOLETA'; END IF;
 IF p_estado='ENVIADO' AND e.estado<>'RESERVADO' THEN RAISE EXCEPTION 'SN_DESPACHO_JA_RESERVADO'; END IF;
 IF p_estado='INCERTO' AND e.estado IN ('INCERTO','CONFIRMADO') THEN RETURN; END IF;
 -- sn_arbitrar rechecks mandate, ACL, current composition and inputs for ENVIADO.
 UPDATE public.sn_envio SET estado=p_estado,versao=versao+1,autor_id=p_autor,correlacao=cid,hash_fonte=p_hash WHERE id=e.id;
 UPDATE public.sn_obrigacao SET estado_reserva=p_estado,versao=versao+1,autor_id=p_autor,correlacao=cid,hash_fonte=p_hash WHERE id=e.obrigacao_id;
END $$;
REVOKE ALL ON FUNCTION public.sn_mudar_despacho(text,text,date,uuid,text,text,text) FROM PUBLIC;

-- Internal reconciliation accepts only a proof already classified and bound by
-- the server response reader. It cannot reserve, reset, or authorize another send.
CREATE FUNCTION public.sn_confirmar_despacho(p_portal text,p_autor text,p_pa date,p_chave text,
 p_calculo text,p_comando text,p_cnpj text,p_digest text,p_protegido text,p_prova text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE ctx record; e public.sn_envio; c public.sn_composicao; v public.sn_vinculo;
 o public.sn_obrigacao; pos uuid; anterior uuid; cid uuid:=gen_random_uuid(); existente public.sn_declaracao;
BEGIN
 SELECT * INTO STRICT ctx FROM public.sn_contexto(p_portal,p_autor,p_pa);
 IF ctx.org_id::text IS DISTINCT FROM current_setting('altan.org_id',true)
  OR NOT public.sn_acesso_carteira(ctx.org_id,ctx.carteira_id,true) OR ctx.papel<>'MATRIZ'
  OR p_protegido IS NULL OR p_protegido !~ '^(kms-v1|v1):'
  OR p_prova IS NULL OR p_prova !~ '^[0-9a-f]{64}$'
  OR p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'SN_PROVA_OFICIAL_AUSENTE'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sn_arbitro:'||ctx.identidade_fiscal,0));
 SELECT * INTO STRICT e FROM public.sn_envio WHERE org_id=ctx.org_id AND carteira_id=ctx.carteira_id AND chave=p_chave AND pa=p_pa FOR UPDATE;
 SELECT * INTO STRICT c FROM public.sn_composicao WHERE id=e.composicao_id;
 SELECT * INTO STRICT v FROM public.sn_vinculo WHERE id=c.matriz_id;
 IF e.comando_fs12_id IS DISTINCT FROM p_comando OR c.manifesto->>'calculoId' IS DISTINCT FROM p_calculo
  OR v.id<>ctx.vinculo_id OR v.cnpj_completo IS DISTINCT FROM p_cnpj THEN RAISE EXCEPTION 'SN_PROVA_DIVERGENTE'; END IF;
 IF e.estado='CONFIRMADO' THEN
  SELECT * INTO STRICT existente FROM public.sn_declaracao WHERE envio_id=e.id;
  IF existente.hash_oficial<>p_prova OR NOT EXISTS(SELECT 1 FROM public.sn_posicao WHERE id=existente.posicao_id AND digest_protocolo=p_digest)
   THEN RAISE EXCEPTION 'SN_PROVA_DIVERGENTE'; END IF;
  RETURN;
 END IF;
 IF e.estado NOT IN ('ENVIADO','INCERTO') THEN RAISE EXCEPTION 'SN_TRANSICAO_SEM_PROVA'; END IF;
 SELECT * INTO STRICT o FROM public.sn_obrigacao WHERE id=e.obrigacao_id FOR UPDATE;
 IF o.sequencia_confirmada+1<>e.sequencia_alvo THEN RAISE EXCEPTION 'SN_SEQUENCIA_INVALIDA'; END IF;
 SELECT id INTO anterior FROM public.sn_posicao WHERE obrigacao_id=o.id AND sequencia=o.sequencia_confirmada;
 INSERT INTO public.sn_posicao(obrigacao_id,sequencia,digest_protocolo,tipo,autor_id,correlacao,hash_fonte)
 VALUES(o.id,e.sequencia_alvo,p_digest,e.tipo,p_autor,cid,p_prova) RETURNING id INTO pos;
 UPDATE public.sn_envio SET estado='CONFIRMADO',prova_conciliacao=p_prova,versao=versao+1,
  autor_id=p_autor,correlacao=cid,hash_fonte=p_prova WHERE id=e.id;
 INSERT INTO public.sn_declaracao(org_id,carteira_id,identidade_fiscal,especie,pa,obrigacao_id,posicao_id,
  envio_id,matriz_id,portal_id,empresa_id,cnpj_completo,origem,prova_acesso,protocolo_protegido,hash_oficial,
  antecessora_posicao_id,autor_id,correlacao,hash_fonte)
 VALUES(e.org_id,e.carteira_id,e.identidade_fiscal,e.especie,e.pa,o.id,pos,e.id,v.id,v.portal_id,v.empresa_id,
  v.cnpj_completo,'ENVIO_LOCAL',p_prova,p_protegido,p_prova,anterior,p_autor,cid,p_prova);
 UPDATE public.sn_obrigacao SET sequencia_confirmada=e.sequencia_alvo,estado_reserva='LIVRE',
  versao=versao+1,autor_id=p_autor,correlacao=cid,hash_fonte=p_prova WHERE id=o.id;
END $$;
REVOKE ALL ON FUNCTION public.sn_confirmar_despacho(text,text,date,text,text,text,text,text,text,text) FROM PUBLIC;
COMMIT;
