-- 43.8: autoria SISTEMA somente na custodia do DAS mensal e evento derivado.
-- Sem usuario artificial, seed, nova tabela ou GRANT de runtime.
BEGIN;
ALTER TABLE public.sn_documento ALTER COLUMN autor_id DROP NOT NULL;
ALTER TABLE public.sn_evento ALTER COLUMN autor_id DROP NOT NULL;
ALTER TABLE public.sn_documento ADD CONSTRAINT sn_documento_autoria_delimitada
 CHECK (autor_id IS NOT NULL OR (tipo='DAS' AND guia_id IS NOT NULL));
ALTER TABLE public.sn_evento ADD CONSTRAINT sn_evento_autoria_delimitada
 CHECK (autor_id IS NOT NULL OR (tipo='sn_documento' AND origem='TRIGGER'
   AND sistema_origem IS NOT DISTINCT FROM 'ALTAN:ROTINA_DAS:SISTEMA'));
-- Replay pertence a uma referencia. PDF igual apos exclusao tem outra revisao,
-- sem modificar o documento historico. Demais documentos conservam unicidade.
ALTER TABLE public.sn_documento DROP CONSTRAINT sn_documento_org_id_carteira_id_declaracao_id_tipo_hash_key;
CREATE UNIQUE INDEX sn_documento_hash_sem_referencia_uq
 ON public.sn_documento(org_id,carteira_id,declaracao_id,tipo,hash)
 WHERE tipo<>'DAS' OR guia_id IS NULL;
CREATE UNIQUE INDEX sn_documento_das_referencia_hash_uq
 ON public.sn_documento(org_id,carteira_id,declaracao_id,tipo,hash,guia_id)
 WHERE tipo='DAS' AND guia_id IS NOT NULL;

CREATE FUNCTION public.sn_prova_custodia_das_sistema(p_guia text,p_org uuid,p_carteira uuid,
 p_pa date,p_digest text,p_hash text,p_execucao jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE ctx record; g public."Guide"; chamada public.serpro_chamadas;
 resposta jsonb; despacho jsonb; captura jsonb; circular public.company_monthly_circulars;
 snapshot public.apuracao_snapshots; prova jsonb;
BEGIN
 IF p_execucao->>'executor' IS DISTINCT FROM 'SISTEMA'
   OR p_execucao->>'rotina' IS DISTINCT FROM 'das'
   OR nullif(p_execucao->>'claimKey','') IS NULL OR nullif(p_execucao->>'owner','') IS NULL THEN
  RAISE EXCEPTION 'SN_AUTORIA_SISTEMA_INVALIDA';
 END IF;
 SELECT * INTO STRICT g FROM public."Guide" WHERE id=p_guia FOR UPDATE;
 SELECT * INTO STRICT ctx FROM public.sn_contexto_das_rotina(
   p_execucao->>'claimKey',p_execucao->>'owner',g."portalClientId",p_pa);
 IF ctx.org_id IS DISTINCT FROM p_org OR ctx.carteira_id IS DISTINCT FROM p_carteira
   OR g.tipo IS DISTINCT FROM 'SIMPLES' OR g.source IS DISTINCT FROM 'SERPRO'
   OR g.status NOT IN ('PENDING','PROCESSED') OR g.extracted->'cancelamentoGuia' IS NOT NULL
   OR g."parcelamentoId" IS NOT NULL OR g."numeroParcela" IS NOT NULL
   OR EXISTS(SELECT 1 FROM public.parcelas p WHERE p."guiaId"=g.id)
   OR g.competencia IS DISTINCT FROM to_char(p_pa,'YYYY-MM')
   OR g.hash IS DISTINCT FROM p_hash OR g."pdfBytes" IS NULL
   OR encode(sha256(g."pdfBytes"),'hex') IS DISTINCT FROM p_hash THEN
  RAISE EXCEPTION 'SN_AUTORIA_SISTEMA_INVALIDA';
 END IF;
 SELECT * INTO STRICT circular FROM public.company_monthly_circulars c
 WHERE c."portalClientId"=g."portalClientId" AND c.competencia=g.competencia FOR SHARE;
 SELECT * INTO snapshot FROM public.apuracao_snapshots s
 WHERE s."portalClientId"=g."portalClientId" AND s.competencia=g.competencia FOR SHARE;
 IF nullif(circular."pgdasNumeroDeclaracao",'') IS NULL
   OR g.extracted->>'pgdasNumeroDeclaracao' IS DISTINCT FROM circular."pgdasNumeroDeclaracao"
   OR encode(sha256(convert_to(to_jsonb(circular."pgdasNumeroDeclaracao")::text,'UTF8')),'hex') IS DISTINCT FROM p_digest
   OR ((snapshot."numeroDeclaracao" IS NOT NULL OR snapshot."idempotencyKey" LIKE 'reaberta:%'
       OR snapshot."simulacaoSerpro"->'_portalCalculo'->'reaberturaReferencia' IS NOT NULL)
     AND snapshot.estado IS DISTINCT FROM 'transmitida')
   OR (circular.metadata->>'declaracaoPendente' IS NOT NULL
     AND circular.metadata->>'declaracaoPendente' IS DISTINCT FROM circular."pgdasNumeroDeclaracao")
   OR (circular.metadata->'dasRetificacao'->>'estado'='PENDENTE'
     AND circular.metadata->'dasRetificacao'->>'numeroDeclaracaoAnterior'=circular."pgdasNumeroDeclaracao") THEN
  RAISE EXCEPTION 'SN_DAS_VERSAO_NAO_COMPROVADA';
 END IF;
 captura:=g.extracted->'execucaoSistema';
 IF captura->>'executor' IS DISTINCT FROM 'SISTEMA' OR captura->>'rotina' IS DISTINCT FROM 'das'
   OR nullif(captura->>'claimKey','') IS NULL OR nullif(captura->>'owner','') IS NULL THEN
  RAISE EXCEPTION 'SN_AUTORIA_SISTEMA_INVALIDA';
 END IF;
 SELECT * INTO STRICT chamada FROM public.serpro_chamadas r
 WHERE r.id=g.extracted->'operacaoDas'->>'reservaId' FOR SHARE;
 SELECT s.value INTO STRICT despacho FROM public."AppSetting" s WHERE s.key='serpro_dispatch:'||chamada.id FOR SHARE;
 SELECT c.resposta INTO STRICT resposta FROM public.serpro_respostas_cache c WHERE c.chave=chamada.assinatura FOR SHARE;
 IF chamada."userId" IS NOT NULL OR chamada.origem IS DISTINCT FROM 'worker:serpro_pgdasd'
   OR chamada."portalClientId" IS DISTINCT FROM g."portalClientId"
   OR chamada.cnpj IS DISTINCT FROM regexp_replace(g.cnpj,'[^0-9]','','g')
   OR chamada.competencia IS DISTINCT FROM g.competencia OR chamada."idSistema" IS DISTINCT FROM 'PGDASD'
   OR NOT coalesce(chamada."idServico" IN ('GERARDAS12','GERARDASCOBRANCA17'),false) OR chamada.rota IS DISTINCT FROM '/Emitir'
   OR chamada.status NOT IN ('reservada','incerta','ok')
   OR despacho->>'reservaId' IS DISTINCT FROM chamada.id OR despacho->>'companyId' IS DISTINCT FROM g."portalClientId"
   OR despacho->'execucaoSistema' IS DISTINCT FROM captura
   OR resposta->>'tipo' IS DISTINCT FROM 'ALTAN_DAS_CACHE_V1'
   OR resposta->>'reservaId' IS DISTINCT FROM chamada.id
   OR resposta->>'hashDocumento' IS DISTINCT FROM p_hash
   OR resposta->'resposta' IS DISTINCT FROM g.extracted->'rawPayload' THEN
  RAISE EXCEPTION 'SN_AUTORIA_SISTEMA_INVALIDA';
 END IF;
 prova:=jsonb_build_object('executor','SISTEMA','execucao',p_execucao,'captura',captura,
   'orgId',p_org,'carteiraId',p_carteira,'portalClientId',g."portalClientId",'pa',p_pa,
   'guiaId',g.id,'reservaId',chamada.id,'digest',p_digest,'hash',p_hash);
 RETURN prova || jsonb_build_object('hashProva',encode(sha256(convert_to(prova::text,'UTF8')),'hex'));
END $$;
REVOKE ALL ON FUNCTION public.sn_prova_custodia_das_sistema(text,uuid,uuid,date,text,text,jsonb) FROM PUBLIC;

CREATE FUNCTION public.sn_custodiar_documento(p_portal text,p_autor text,p_pa date,
 p_digest text,p_tipo text,p_hash text,p_local text,p_guia text,p_execucao jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE ctx record; d public.sn_declaracao; anterior public.sn_documento; existente public.sn_documento;
 arquivo text:=gen_random_uuid()::text; resultado uuid:=gen_random_uuid(); correlacao uuid:=gen_random_uuid();
 prova jsonb; marcador_anterior text:=current_setting('altan.das_custodia',true);
BEGIN
 IF p_autor IS NULL THEN
  IF p_tipo IS DISTINCT FROM 'DAS' OR p_guia IS NULL OR p_execucao IS NULL THEN RAISE EXCEPTION 'SN_AUTORIA_INVALIDA'; END IF;
  SELECT * INTO STRICT ctx FROM public.sn_contexto_das_rotina(p_execucao->>'claimKey',p_execucao->>'owner',p_portal,p_pa);
  prova:=public.sn_prova_custodia_das_sistema(p_guia,ctx.org_id,ctx.carteira_id,p_pa,p_digest,p_hash,p_execucao);
  PERFORM set_config('altan.org_id',ctx.org_id::text,true);
 ELSE
  IF p_execucao IS NOT NULL THEN RAISE EXCEPTION 'SN_AUTORIA_INVALIDA'; END IF;
  SELECT * INTO STRICT ctx FROM public.sn_contexto(p_portal,p_autor,p_pa);
  IF ctx.org_id::text IS DISTINCT FROM current_setting('altan.org_id',true)
    OR ctx.papel<>'MATRIZ' OR NOT public.sn_acesso_carteira(ctx.org_id,ctx.carteira_id,true) THEN
   RAISE EXCEPTION 'SN_CUSTODIA_INELEGIVEL';
  END IF;
 END IF;
 IF p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$' OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$'
   OR p_local IS NULL OR p_local !~ '^(kms-v1|v1):' OR p_tipo IS NULL OR p_tipo NOT IN ('DECLARACAO','RECIBO','DAS') THEN
  RAISE EXCEPTION 'SN_CUSTODIA_INELEGIVEL';
 END IF;
 SELECT x.* INTO STRICT d FROM public.sn_declaracao x JOIN public.sn_posicao p ON p.id=x.posicao_id
 WHERE x.org_id=ctx.org_id AND x.carteira_id=ctx.carteira_id AND x.portal_id=p_portal
   AND x.pa=p_pa AND x.matriz_id=ctx.vinculo_id AND p.digest_protocolo=p_digest;
 PERFORM pg_advisory_xact_lock(hashtextextended('sn_custodia_posicao:'||d.posicao_id,0));
 SELECT * INTO existente FROM public.sn_documento WHERE declaracao_id=d.id AND tipo=p_tipo AND hash=p_hash
   AND (p_tipo<>'DAS' OR guia_id IS NOT DISTINCT FROM p_guia);
 IF FOUND THEN
  IF existente.guia_id IS DISTINCT FROM p_guia THEN RAISE EXCEPTION 'SN_CUSTODIA_INCOMPATIVEL'; END IF;
  RETURN existente.id;
 END IF;
 SELECT * INTO anterior FROM public.sn_documento WHERE declaracao_id=d.id AND tipo=p_tipo ORDER BY rev DESC LIMIT 1;
 INSERT INTO public.documents(id,"portalClientId","guideId","contentHash","updatedAt")
 VALUES(arquivo,p_portal,p_guia,p_hash,transaction_timestamp());
 IF p_autor IS NULL THEN
  PERFORM set_config('altan.das_custodia',jsonb_build_object('documentoId',resultado,'correlacao',correlacao,'prova',prova)::text,true);
 END IF;
 INSERT INTO public.sn_documento(id,org_id,carteira_id,declaracao_id,documento_id,guia_id,pa,portal_id,
  empresa_id,cnpj_completo,tipo,rev,anterior_id,identificador_oficial,hash,localizacao_protegida,
  origem,validado_em,prova_validacao,autor_id,correlacao,hash_fonte)
 VALUES(resultado,d.org_id,d.carteira_id,d.id,arquivo,p_guia,d.pa,d.portal_id,d.empresa_id,d.cnpj_completo,
  p_tipo,coalesce(anterior.rev,0)+1,anterior.id,p_digest,p_hash,p_local,'RETORNO_OFICIAL',
  transaction_timestamp(),p_hash,p_autor,correlacao,p_hash);
 PERFORM set_config('altan.das_custodia',coalesce(marcador_anterior,''),true);
 RETURN resultado;
END $$;
REVOKE ALL ON FUNCTION public.sn_custodiar_documento(text,text,date,text,text,text,text,text,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.sn_custodiar_documento(p_portal text,p_autor text,p_pa date,
 p_digest text,p_tipo text,p_hash text,p_local text,p_guia text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF p_autor IS NULL THEN RAISE EXCEPTION 'SN_AUTORIA_INVALIDA'; END IF;
 RETURN public.sn_custodiar_documento(p_portal,p_autor,p_pa,p_digest,p_tipo,p_hash,p_local,p_guia,NULL);
END $$;
REVOKE ALL ON FUNCTION public.sn_custodiar_documento(text,text,date,text,text,text,text,text) FROM PUBLIC;

-- Guardas e auditoria existentes: demais ramos mantidos.
CREATE OR REPLACE FUNCTION public.sn_contexto_das_rotina(p_claim text,p_owner text,p_portal text,p_pa date)
RETURNS TABLE (org_id uuid,carteira_id uuid,vinculo_id uuid,identidade_fiscal text,portais text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE reserva jsonb; configuracao jsonb; matriz public.sn_vinculo; quantidade bigint; politica jsonb; politica_empresa jsonb;
BEGIN
 IF current_setting('transaction_isolation')<>'serializable'
   OR p_claim IS NULL OR p_claim NOT LIKE 'fiscal_schedule:das:%'
   OR nullif(p_owner,'') IS NULL OR nullif(p_portal,'') IS NULL
   OR p_pa IS NULL OR NOT isfinite(p_pa) OR extract(day FROM p_pa)<>1 THEN
  RAISE EXCEPTION 'SN_DAS_ROTINA_NAO_AUTORIZADA';
 END IF;
 -- Mesmos locks das politicas existentes; nenhum transporte dentro desta tx.
 PERFORM pg_advisory_xact_lock(73517002);
 PERFORM pg_advisory_xact_lock(hashtext('company_automation:'||p_portal));
 SELECT s.value INTO politica FROM public."AppSetting" s WHERE s.key='automacao_ciclo_fiscal' FOR SHARE;
 SELECT s.value INTO politica_empresa FROM public."AppSetting" s WHERE s.key='company_automation_policy:'||p_portal FOR SHARE;
 IF (politica IS NOT NULL AND (politica->>'paused' IS DISTINCT FROM 'false'))
   OR (politica_empresa IS NOT NULL AND politica_empresa->>'paused' IS DISTINCT FROM 'false') THEN
  RAISE EXCEPTION 'SN_DAS_ROTINA_NAO_AUTORIZADA';
 END IF;
 PERFORM 1 FROM public.company_rotinas r WHERE r."portalClientId"=p_portal AND r.rotina='das' FOR SHARE;
 SELECT s.value INTO reserva FROM public."AppSetting" s WHERE s.key=p_claim FOR SHARE;
 SELECT jsonb_build_object('enabled',s.value->'enabled','agenda',s.value->'rotinas'->'das')
 INTO configuracao FROM public."AppSetting" s WHERE s.key='serpro_runtime_settings' FOR SHARE;
 configuracao:=coalesce(configuracao,'{"enabled":null,"agenda":null}'::jsonb);
 IF reserva IS NULL OR reserva->>'routine' IS DISTINCT FROM 'das'
   OR reserva->>'status' IS DISTINCT FROM 'RUNNING' OR reserva->>'owner' IS DISTINCT FROM p_owner
   OR reserva->>'competencia' IS DISTINCT FROM to_char(p_pa,'YYYY-MM')
   OR coalesce((reserva->>'leaseUntil')::timestamptz,'-infinity')<=clock_timestamp()
   OR (politica IS NOT NULL AND politica->'version' IS DISTINCT FROM reserva->'cicloFiscalVersion')
   OR (politica->>'resumedAt' IS NOT NULL AND (nullif(reserva->>'scheduledAt','') IS NULL OR (reserva->>'scheduledAt')::timestamptz<=(politica->>'resumedAt')::timestamptz))
   OR (politica_empresa->>'resumedAt' IS NOT NULL AND (nullif(reserva->>'scheduledAt','') IS NULL OR (reserva->>'scheduledAt')::timestamptz<=(politica_empresa->>'resumedAt')::timestamptz))
   OR reserva->'configuracaoDas' IS DISTINCT FROM configuracao
   OR reserva->'agendaResolvidaDas'->>'enabled' IS DISTINCT FROM 'true'
   OR reserva->'agendaResolvidaDas'->'agenda'->>'enabled' IS DISTINCT FROM 'true'
   OR NOT EXISTS(SELECT 1 FROM public.company_rotinas r
     WHERE r."portalClientId"=p_portal AND r.rotina='das' AND r.enabled) THEN
  RAISE EXCEPTION 'SN_DAS_ROTINA_NAO_AUTORIZADA';
 END IF;
 -- O caller interno tambem revalida pausas global/empresarial e agenda resolvida.
 -- Portal identifica a selecao ja autorizada; nunca procura pela raiz do CNPJ.
 SELECT count(*) INTO quantidade FROM public.sn_vinculo v
 WHERE v.portal_id=p_portal AND daterange(v.inicio,v.fim,'[)') @> p_pa;
 IF quantidade<>1 THEN RAISE EXCEPTION 'SN_DAS_VINCULO_NAO_COMPROVADO'; END IF;
 SELECT v.* INTO matriz FROM public.sn_vinculo v
 JOIN public.sn_organizacao o ON o.id=v.org_id AND o.estado='ATIVA'
 JOIN public.sn_carteira k ON k.org_id=v.org_id AND k.id=v.carteira_id AND k.estado='ATIVA'
 JOIN public."PortalClient" pc ON pc.id=v.portal_id AND pc."companyId"=v.empresa_id
 JOIN public."Company" co ON co.id=v.empresa_id
 WHERE v.portal_id=p_portal AND v.papel='MATRIZ' AND v.situacao='ATIVO'
   AND pc.status IS DISTINCT FROM 'SUSPENSA'
   AND daterange(v.inicio,v.fim,'[)') @> p_pa
   AND upper(btrim(coalesce(nullif(co."regimeTributario",''),co."tipoTributario",'')))='SIMPLES'
 FOR SHARE OF v,o,k,pc,co;
 IF matriz.id IS NULL THEN RAISE EXCEPTION 'SN_DAS_VINCULO_NAO_COMPROVADO'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sn_carteira:'||matriz.carteira_id,0));
 PERFORM 1 FROM public.sn_vinculo v JOIN public."PortalClient" pc ON pc.id=v.portal_id
 JOIN public."Company" co ON co.id=v.empresa_id
 WHERE v.org_id=matriz.org_id AND v.carteira_id=matriz.carteira_id AND daterange(v.inicio,v.fim,'[)') @> p_pa
 FOR SHARE OF v,pc,co;
 SELECT count(*) INTO quantidade FROM public.sn_vinculo v
 WHERE v.org_id=matriz.org_id AND v.carteira_id=matriz.carteira_id AND v.papel='MATRIZ'
   AND daterange(v.inicio,v.fim,'[)') @> p_pa;
 IF quantidade<>1 OR EXISTS(SELECT 1 FROM public.sn_vinculo v
   WHERE v.org_id=matriz.org_id AND v.carteira_id=matriz.carteira_id AND daterange(v.inicio,v.fim,'[)') @> p_pa
     AND NOT EXISTS(SELECT 1 FROM public."PortalClient" pc JOIN public."Company" co ON co.id=pc."companyId"
       WHERE pc.id=v.portal_id AND co.id=v.empresa_id
         AND regexp_replace(pc.cnpj,'[^0-9]','','g')=v.cnpj_completo
         AND regexp_replace(co.cnpj,'[^0-9]','','g')=v.cnpj_completo)) THEN
  RAISE EXCEPTION 'SN_DAS_VINCULO_NAO_COMPROVADO';
 END IF;
 RETURN QUERY SELECT matriz.org_id,matriz.carteira_id,matriz.id,k.identidade_fiscal::text,
   array_agg(v.portal_id ORDER BY v.portal_id)
 FROM public.sn_carteira k JOIN public.sn_vinculo v ON v.org_id=k.org_id AND v.carteira_id=k.id
 WHERE k.org_id=matriz.org_id AND k.id=matriz.carteira_id AND daterange(v.inicio,v.fim,'[)') @> p_pa
 GROUP BY k.identidade_fiscal;
END $$;

CREATE OR REPLACE FUNCTION public.sn_guardar_linha() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE n jsonb; a jsonb; o uuid; c uuid; marcador jsonb; prova jsonb; pai public.sn_documento;
BEGIN
 IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'SN_HISTORICO_IMUTAVEL'; END IF;
 IF current_setting('transaction_isolation') <> 'serializable' THEN
  RAISE EXCEPTION 'SN_TRANSACAO_SERIALIZABLE_OBRIGATORIA';
 END IF;
 n := to_jsonb(NEW);
 IF n->>'autor_id' IS NULL THEN
  marcador:=nullif(current_setting('altan.das_custodia',true),'')::jsonb;
  IF TG_OP<>'INSERT' OR marcador IS NULL THEN RAISE EXCEPTION 'SN_AUTORIA_INVALIDA'; END IF;
  IF TG_TABLE_NAME='sn_documento' THEN
   IF NEW.tipo<>'DAS' OR NEW.guia_id IS NULL OR marcador->>'documentoId' IS DISTINCT FROM NEW.id::text
     OR marcador->>'correlacao' IS DISTINCT FROM NEW.correlacao::text THEN RAISE EXCEPTION 'SN_AUTORIA_INVALIDA'; END IF;
   prova:=public.sn_prova_custodia_das_sistema(NEW.guia_id,NEW.org_id,NEW.carteira_id,NEW.pa,
     NEW.identificador_oficial,NEW.hash,marcador->'prova'->'execucao');
   IF prova IS DISTINCT FROM marcador->'prova' THEN RAISE EXCEPTION 'SN_AUTORIA_INVALIDA'; END IF;
  ELSIF TG_TABLE_NAME='sn_evento' THEN
   SELECT * INTO STRICT pai FROM public.sn_documento WHERE id=(marcador->>'documentoId')::uuid;
   IF pg_trigger_depth()<2 OR pai.autor_id IS NOT NULL OR pai.tipo<>'DAS'
     OR NEW.tipo<>'sn_documento' OR NEW.chave_interna IS DISTINCT FROM pai.id::text
     OR NEW.acao IS DISTINCT FROM 'INSERT:sn_documento:'||pai.id::text OR NEW.seq<>1 OR NEW.antes_hash IS NOT NULL
     OR NEW.org_id IS DISTINCT FROM pai.org_id OR NEW.carteira_id IS DISTINCT FROM pai.carteira_id
     OR NEW.correlacao IS DISTINCT FROM pai.correlacao OR NEW.hash_fonte IS DISTINCT FROM pai.hash_fonte
     OR NEW.depois_hash IS DISTINCT FROM encode(sha256(convert_to(to_jsonb(pai)::text,'UTF8')),'hex')
     OR NEW.origem<>'TRIGGER' OR NEW.sistema_origem IS DISTINCT FROM 'ALTAN:ROTINA_DAS:SISTEMA'
     OR NEW.chave_origem IS DISTINCT FROM 'sn_documento:'||pai.id::text
     OR NEW.revisao_origem IS DISTINCT FROM marcador->'prova'->'execucao'->>'owner'
     OR NEW.hash_origem IS DISTINCT FROM marcador->'prova'->>'hashProva' THEN RAISE EXCEPTION 'SN_AUTORIA_INVALIDA'; END IF;
   prova:=public.sn_prova_custodia_das_sistema(pai.guia_id,pai.org_id,pai.carteira_id,pai.pa,
     pai.identificador_oficial,pai.hash,marcador->'prova'->'execucao');
   IF prova IS DISTINCT FROM marcador->'prova' THEN RAISE EXCEPTION 'SN_AUTORIA_INVALIDA'; END IF;
  ELSE RAISE EXCEPTION 'SN_AUTORIA_INVALIDA'; END IF;
 ELSIF nullif(current_setting('altan.user_id',true),'') IS NULL
    OR n->>'autor_id' IS DISTINCT FROM current_setting('altan.user_id',true) THEN
  RAISE EXCEPTION 'SN_AUTORIA_INVALIDA';
 END IF;
 IF TG_TABLE_NAME NOT IN ('sn_obrigacao','sn_posicao') THEN
  o := CASE WHEN TG_TABLE_NAME='sn_organizacao' THEN NEW.id ELSE (n->>'org_id')::uuid END;
  IF o::text IS DISTINCT FROM nullif(current_setting('altan.org_id',true),'') THEN
   RAISE EXCEPTION 'SN_ESCOPO_INVALIDO';
  END IF;
 END IF;
 IF TG_OP='UPDATE' THEN
  a := to_jsonb(OLD);
  IF TG_TABLE_NAME NOT IN ('sn_organizacao','sn_membro','sn_carteira','sn_vinculo','sn_mandato','sn_obrigacao','sn_envio') THEN
   RAISE EXCEPTION 'SN_HISTORICO_IMUTAVEL';
  END IF;
  IF n->>'id' IS DISTINCT FROM a->>'id' OR n->>'org_id' IS DISTINCT FROM a->>'org_id'
     OR n->>'carteira_id' IS DISTINCT FROM a->>'carteira_id'
     OR (n->>'versao')::bigint <> (a->>'versao')::bigint+1 THEN
   RAISE EXCEPTION 'SN_REVISAO_INVALIDA';
  END IF;
 END IF;
 NEW.instante := transaction_timestamp();
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.sn_auditar() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE n jsonb:=to_jsonb(NEW); a jsonb; o uuid; c uuid; seq bigint; tipo_evento text:=TG_TABLE_NAME; marcador jsonb;
BEGIN
 IF TG_OP='UPDATE' THEN a:=to_jsonb(OLD); END IF;
 IF TG_TABLE_NAME IN ('sn_obrigacao','sn_posicao') THEN
  o:=nullif(current_setting('altan.org_id',true),'')::uuid;
 ELSE
  o:=CASE WHEN TG_TABLE_NAME='sn_organizacao' THEN NEW.id ELSE (n->>'org_id')::uuid END;
 END IF;
 c:=(n->>'carteira_id')::uuid;
 PERFORM pg_advisory_xact_lock(hashtextextended('sn_evento:'||o||':'||tipo_evento||':'||NEW.id,0));
 SELECT coalesce(max(e.seq),0)+1 INTO seq FROM public.sn_evento e
  WHERE e.org_id=o AND e.tipo=tipo_evento AND e.chave_interna=NEW.id::text;
 IF TG_TABLE_NAME='sn_documento' AND NEW.autor_id IS NULL THEN
  marcador:=nullif(current_setting('altan.das_custodia',true),'')::jsonb;
  INSERT INTO public.sn_evento(org_id,carteira_id,acao,tipo,chave_interna,seq,antes_hash,depois_hash,
    origem,autor_id,correlacao,hash_fonte,sistema_origem,chave_origem,revisao_origem,hash_origem)
  VALUES(o,c,'INSERT:sn_documento:'||NEW.id, 'sn_documento',NEW.id::text,seq,NULL,
    encode(sha256(convert_to(n::text,'UTF8')),'hex'),'TRIGGER',NULL,NEW.correlacao,NEW.hash_fonte,
    'ALTAN:ROTINA_DAS:SISTEMA','sn_documento:'||NEW.id::text,
    marcador->'prova'->'execucao'->>'owner',marcador->'prova'->>'hashProva');
  RETURN NULL;
 END IF;
 INSERT INTO public.sn_evento(org_id,carteira_id,acao,tipo,chave_interna,seq,antes_hash,depois_hash,
    origem,autor_id,correlacao,hash_fonte)
 VALUES(o,c,TG_OP||':'||tipo_evento||':'||NEW.id,tipo_evento,NEW.id::text,seq,
    CASE WHEN a IS NULL THEN NULL ELSE encode(sha256(convert_to(a::text,'UTF8')),'hex') END,
    encode(sha256(convert_to(n::text,'UTF8')),'hex'),'TRIGGER',NEW.autor_id,NEW.correlacao,NEW.hash_fonte);
 RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.sn_validar_fontes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v public.sn_vinculo; l public.sn_apuracao_local; f record; d public.sn_declaracao;
BEGIN
 IF TG_TABLE_NAME='sn_apuracao_local' THEN
  SELECT * INTO STRICT v FROM public.sn_vinculo WHERE org_id=NEW.org_id AND carteira_id=NEW.carteira_id AND id=NEW.vinculo_id;
  IF NOT (daterange(v.inicio,v.fim,'[)') @> NEW.pa::date)
     OR NOT public.sn_acesso_portal(NEW.org_id,v.portal_id,true) THEN RAISE EXCEPTION 'SN_CONTEXTO_INVALIDO'; END IF;
  IF NEW.snapshot_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.apuracao_snapshots s WHERE s.id=NEW.snapshot_id AND s."portalClientId"=v.portal_id AND s.competencia=to_char(NEW.pa,'YYYY-MM')
  ) THEN RAISE EXCEPTION 'SN_FONTE_INCOMPATIVEL'; END IF;
 ELSIF TG_TABLE_NAME='sn_parcela' AND to_jsonb(NEW)->>'nota_id' IS NOT NULL THEN
  SELECT * INTO STRICT l FROM public.sn_apuracao_local WHERE org_id=NEW.org_id AND carteira_id=NEW.carteira_id AND id=NEW.apuracao_id;
  SELECT * INTO STRICT v FROM public.sn_vinculo WHERE org_id=l.org_id AND carteira_id=l.carteira_id AND id=l.vinculo_id;
  IF NOT EXISTS (SELECT 1 FROM public."PortalInvoice" n WHERE n.id=NEW.nota_id AND n."clientId"=v.portal_id
    AND n.papel='EMIT' AND date_trunc('month',n.competencia)::date=l.pa
    AND regexp_replace(n."emitenteDoc",'[^0-9]','','g')=v.cnpj_completo) THEN
   RAISE EXCEPTION 'SN_NOTA_INCOMPATIVEL';
  END IF;
 ELSIF TG_TABLE_NAME='sn_base_mensal' AND to_jsonb(NEW)->>'fs12_id' IS NOT NULL THEN
  IF NOT EXISTS (SELECT 1 FROM public.apuracao_fs12_revisoes fs12
   JOIN public.sn_vinculo vinculo_fs12 ON vinculo_fs12.portal_id=fs12."portalClientId" AND vinculo_fs12.empresa_id=fs12."companyId"
   WHERE fs12.id=NEW.fs12_id AND vinculo_fs12.org_id=NEW.org_id AND vinculo_fs12.carteira_id=NEW.carteira_id
     AND public.sn_acesso_portal(vinculo_fs12.org_id,vinculo_fs12.portal_id,true)) THEN RAISE EXCEPTION 'SN_FOLHA_INCOMPATIVEL'; END IF;
 ELSIF TG_TABLE_NAME='sn_documento' THEN
  SELECT * INTO STRICT d FROM public.sn_declaracao WHERE org_id=NEW.org_id AND carteira_id=NEW.carteira_id AND id=NEW.declaracao_id;
  -- TaxDocument nullable nao prova titular, PA ou versao: esses campos sao imutaveis
  -- nesta tabela e amarrados por FK a declaracao, com prova de conteudo obrigatoria.
  SELECT * INTO STRICT f FROM public.documents WHERE id=NEW.documento_id FOR SHARE;
  IF lower(f."contentHash")<>NEW.hash OR (f."portalClientId" IS NOT NULL AND f."portalClientId"<>NEW.portal_id)
     OR (f."guideId" IS NOT NULL AND f."guideId" IS DISTINCT FROM NEW.guia_id)
     OR (NEW.autor_id IS NOT NULL AND NOT public.sn_acesso_portal(NEW.org_id,NEW.portal_id,true)) THEN
   RAISE EXCEPTION 'SN_CUSTODIA_INCOMPATIVEL';
  END IF;
  IF NEW.guia_id IS NOT NULL THEN
   IF NOT EXISTS (SELECT 1 FROM public."Guide" g WHERE g.id=NEW.guia_id AND g."portalClientId"=NEW.portal_id
      AND g.competencia=to_char(NEW.pa,'YYYY-MM') AND regexp_replace(g.cnpj,'[^0-9]','','g')=NEW.cnpj_completo
      AND lower(g.hash)=NEW.hash AND g.tipo='SIMPLES') THEN RAISE EXCEPTION 'SN_GUIA_INCOMPATIVEL'; END IF;
   IF EXISTS (SELECT 1 FROM public.sn_documento x WHERE x.guia_id=NEW.guia_id AND x.declaracao_id<>NEW.declaracao_id) THEN
    RAISE EXCEPTION 'SN_GUIA_JA_VINCULADA';
   END IF;
   IF EXISTS (SELECT 1 FROM public.sn_documento x WHERE x.declaracao_id=NEW.declaracao_id
     AND x.tipo='DAS' AND x.guia_id IS NOT NULL AND x.guia_id<>NEW.guia_id
     AND NOT EXISTS(SELECT 1 FROM public."Guide" antiga JOIN public."Guide" nova ON nova.id=NEW.guia_id
       WHERE antiga.id=x.guia_id AND antiga.status='CANCELLED' AND NEW.tipo='DAS'
         AND antiga.tipo='SIMPLES' AND nova.tipo='SIMPLES'
         AND antiga."parcelamentoId" IS NULL AND antiga."numeroParcela" IS NULL
         AND nova."parcelamentoId" IS NULL AND nova."numeroParcela" IS NULL
         AND NOT EXISTS(SELECT 1 FROM public.parcelas p WHERE p."guiaId" IN (antiga.id,nova.id)))) THEN
    RAISE EXCEPTION 'SN_DAS_CONTABILIZAVEL_UNICO';
   END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.sn_proteger_custodia() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE d public.sn_declaracao; f public.documents;
BEGIN
 IF TG_TABLE_NAME='documents' THEN
  -- The row lock serializes this change with a concurrent custody attachment.
  IF EXISTS(SELECT 1 FROM public.sn_documento WHERE documento_id=OLD.id) AND
    (TG_OP='DELETE' OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW."portalClientId" IS DISTINCT FROM OLD."portalClientId"
     OR NEW."guideId" IS DISTINCT FROM OLD."guideId"
     OR NEW."contentHash" IS DISTINCT FROM OLD."contentHash") THEN
   RAISE EXCEPTION 'SN_DOCUMENTO_IMUTAVEL';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO STRICT d FROM public.sn_declaracao WHERE id=NEW.declaracao_id;
 PERFORM pg_advisory_xact_lock(hashtextextended('sn_custodia_posicao:'||d.posicao_id,0));
 SELECT * INTO STRICT f FROM public.documents WHERE id=NEW.documento_id FOR UPDATE;
 IF f."portalClientId" IS DISTINCT FROM NEW.portal_id
   OR f."contentHash" IS NULL OR f."contentHash" !~ '^[0-9a-f]{64}$'
   OR f."contentHash" IS DISTINCT FROM NEW.hash::text
   OR f."guideId" IS DISTINCT FROM NEW.guia_id
   OR EXISTS(SELECT 1 FROM public.sn_documento x WHERE x.documento_id=NEW.documento_id
     AND (x.org_id<>NEW.org_id OR x.carteira_id<>NEW.carteira_id OR x.declaracao_id<>NEW.declaracao_id)) THEN
  RAISE EXCEPTION 'SN_CUSTODIA_INCOMPATIVEL';
 END IF;
 IF NEW.guia_id IS NOT NULL AND EXISTS(
   SELECT 1 FROM public.sn_documento x JOIN public.sn_declaracao y ON y.id=x.declaracao_id
   WHERE y.posicao_id=d.posicao_id AND x.tipo='DAS' AND x.guia_id IS NOT NULL
     AND x.guia_id<>NEW.guia_id
     AND NOT EXISTS(SELECT 1 FROM public."Guide" antiga JOIN public."Guide" nova ON nova.id=NEW.guia_id
       WHERE antiga.id=x.guia_id AND antiga.status='CANCELLED' AND NEW.tipo='DAS'
         AND antiga.tipo='SIMPLES' AND nova.tipo='SIMPLES'
         AND antiga."parcelamentoId" IS NULL AND antiga."numeroParcela" IS NULL
         AND nova."parcelamentoId" IS NULL AND nova."numeroParcela" IS NULL
         AND NOT EXISTS(SELECT 1 FROM public.parcelas p WHERE p."guiaId" IN (antiga.id,nova.id)))) THEN RAISE EXCEPTION 'SN_DAS_CONTABILIZAVEL_UNICO'; END IF;
 RETURN NEW;
END $$;
-- EXECUTE restrito exige provisionamento independente; nenhum grant geral.
COMMIT;

