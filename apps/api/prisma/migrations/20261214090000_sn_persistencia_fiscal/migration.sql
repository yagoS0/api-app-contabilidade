-- Fase 5 / estrutura aditiva. PostgreSQL 16; nenhuma extensao, seed ou backfill.
-- Nao aplicar antes do inventario autorizado. Nao habilita escritor nem despacho.
-- Portas futuras usam Prisma interactive transaction SERIALIZABLE e set_config(...,true).
-- altan.org_id e altan.user_id sao contexto do servidor autenticado, nunca do corpo HTTP.
-- O papel runtime deve ser distinto do owner, NOSUPERUSER/NOBYPASSRLS, sem DDL.
-- Provisionamento e arbitro ficam sem politicas de escrita nem grants ao runtime.
-- SECURITY DEFINER pertence ao owner de migracao, com search_path fixo e EXECUTE revogado.
-- Owner/superuser continua fronteira administrativa; esta migration nao cria/atribui roles.
-- Rollback: suspender escritores, preservar tabelas/evidencias; sem down destrutivo.
BEGIN;

CREATE DOMAIN public.sn_mes AS date
  CHECK (isfinite(VALUE) AND EXTRACT(DAY FROM VALUE) = 1);
CREATE DOMAIN public.sn_hash AS text CHECK (VALUE ~ '^[0-9a-f]{64}$');

CREATE FUNCTION public.sn_cnpj_valido(v text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
DECLARE i integer; s integer; d integer; pesos integer[];
BEGIN
  IF v !~ '^[0-9]{14}$' OR v = repeat(substr(v,1,1),14) THEN RETURN false; END IF;
  pesos := ARRAY[5,4,3,2,9,8,7,6,5,4,3,2];
  s := 0;
  FOR i IN 1..12 LOOP s := s + substr(v,i,1)::integer * pesos[i]; END LOOP;
  d := CASE WHEN s % 11 < 2 THEN 0 ELSE 11 - s % 11 END;
  IF d <> substr(v,13,1)::integer THEN RETURN false; END IF;
  pesos := ARRAY[6,5,4,3,2,9,8,7,6,5,4,3,2];
  s := 0;
  FOR i IN 1..13 LOOP s := s + substr(v,i,1)::integer * pesos[i]; END LOOP;
  d := CASE WHEN s % 11 < 2 THEN 0 ELSE 11 - s % 11 END;
  RETURN d = substr(v,14,1)::integer;
END $$;

CREATE TABLE public.sn_organizacao (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referencia_admin text NOT NULL UNIQUE CHECK (btrim(referencia_admin) <> ''),
  nome text NOT NULL CHECK (btrim(nome) <> ''),
  estado text NOT NULL CHECK (estado IN ('ATIVA','SUSPENSA','ENCERRADA')),
  prova_titularidade public.sn_hash NOT NULL,
  origem_titularidade text NOT NULL CHECK (btrim(origem_titularidade) <> ''),
  verificada_por text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  verificada_em timestamptz NOT NULL,
  versao bigint NOT NULL DEFAULT 1 CHECK (versao > 0),
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public.sn_membro (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.sn_organizacao(id) ON DELETE RESTRICT,
  usuario_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  papel text NOT NULL CHECK (papel IN ('ADMIN','CONTADOR','OPERADOR','AUDITOR')),
  inicio timestamptz NOT NULL,
  fim timestamptz,
  estado text NOT NULL CHECK (estado IN ('ATIVO','REVOGADO')),
  versao bigint NOT NULL DEFAULT 1 CHECK (versao > 0),
  CHECK (isfinite(inicio) AND (fim IS NULL OR (isfinite(fim) AND fim > inicio))),
  CHECK (estado <> 'REVOGADO' OR fim IS NOT NULL),
  UNIQUE (org_id,usuario_id,inicio),
  UNIQUE (org_id,id),
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public.sn_carteira (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.sn_organizacao(id) ON DELETE RESTRICT,
  raiz text NOT NULL CHECK (raiz ~ '^[0-9]{8}$'),
  identidade_fiscal public.sn_hash NOT NULL,
  jurisdicao text NOT NULL CHECK (jurisdicao = 'BR'),
  prova_titularidade public.sn_hash NOT NULL,
  origem_titularidade text NOT NULL CHECK (btrim(origem_titularidade) <> ''),
  estado text NOT NULL CHECK (estado IN ('ATIVA','SUSPENSA','ENCERRADA')),
  versao bigint NOT NULL DEFAULT 1 CHECK (versao > 0),
  UNIQUE (org_id,id),
  UNIQUE (org_id,raiz),
  UNIQUE (org_id,identidade_fiscal),
  UNIQUE (org_id,id,identidade_fiscal),
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public.sn_vinculo (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.sn_organizacao(id) ON DELETE RESTRICT,
  carteira_id uuid NOT NULL,
  FOREIGN KEY (org_id, carteira_id) REFERENCES public.sn_carteira(org_id,id) ON DELETE RESTRICT,
  UNIQUE (org_id, carteira_id, id),
  portal_id text NOT NULL REFERENCES public."PortalClient"(id) ON DELETE RESTRICT,
  empresa_id text NOT NULL REFERENCES public."Company"(id) ON DELETE RESTRICT,
  cnpj_completo text NOT NULL CHECK (public.sn_cnpj_valido(cnpj_completo)),
  papel text NOT NULL CHECK (papel IN ('MATRIZ','FILIAL')),
  situacao text NOT NULL CHECK (situacao IN ('ATIVO','INATIVO','ENCERRADO')),
  inicio public.sn_mes NOT NULL,
  fim public.sn_mes,
  prova_titularidade public.sn_hash NOT NULL,
  origem_titularidade text NOT NULL CHECK (btrim(origem_titularidade) <> ''),
  versao bigint NOT NULL DEFAULT 1 CHECK (versao > 0),
  CHECK (fim IS NULL OR fim > inicio),
  UNIQUE (org_id,carteira_id,portal_id,inicio),
  UNIQUE (org_id,carteira_id,id,portal_id,empresa_id,cnpj_completo),
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public.sn_apuracao_local (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.sn_organizacao(id) ON DELETE RESTRICT,
  carteira_id uuid NOT NULL,
  FOREIGN KEY (org_id, carteira_id) REFERENCES public.sn_carteira(org_id,id) ON DELETE RESTRICT,
  UNIQUE (org_id, carteira_id, id),
  vinculo_id uuid NOT NULL,
  pa public.sn_mes NOT NULL,
  rev bigint NOT NULL CHECK (rev > 0),
  anterior_id uuid,
  movimento text NOT NULL CHECK (movimento IN ('COM_MOVIMENTO','SEM_MOVIMENTO','DESCONHECIDO')),
  suficiencia text NOT NULL CHECK (suficiencia IN ('COMPLETA','INCOMPLETA','CONFLITO')),
  confirmacao_sem_movimento public.sn_hash,
  politica text NOT NULL CHECK (btrim(politica) <> ''),
  memoria jsonb NOT NULL CHECK (jsonb_typeof(memoria) = 'object'),
  receita_interna bigint CHECK (receita_interna >= 0),
  receita_externa bigint CHECK (receita_externa >= 0),
  hash_fontes public.sn_hash NOT NULL,
  snapshot_id text REFERENCES public.apuracao_snapshots(id) ON DELETE RESTRICT,
  CHECK ((rev = 1) = (anterior_id IS NULL)),
  CHECK (movimento <> 'SEM_MOVIMENTO' OR
    (confirmacao_sem_movimento IS NOT NULL AND receita_interna = 0 AND receita_externa = 0 AND suficiencia = 'COMPLETA')),
  CHECK (suficiencia <> 'COMPLETA' OR (receita_interna IS NOT NULL AND receita_externa IS NOT NULL)),
  UNIQUE (org_id,carteira_id,vinculo_id,pa,rev),
  UNIQUE (org_id,carteira_id,id,vinculo_id,pa),
  FOREIGN KEY (org_id,carteira_id,vinculo_id) REFERENCES public.sn_vinculo(org_id,carteira_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id,carteira_id,anterior_id,vinculo_id,pa)
    REFERENCES public.sn_apuracao_local(org_id,carteira_id,id,vinculo_id,pa) ON DELETE RESTRICT,
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public.sn_parcela (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.sn_organizacao(id) ON DELETE RESTRICT,
  carteira_id uuid NOT NULL,
  FOREIGN KEY (org_id, carteira_id) REFERENCES public.sn_carteira(org_id,id) ON DELETE RESTRICT,
  UNIQUE (org_id, carteira_id, id),
  apuracao_id uuid NOT NULL,
  item integer NOT NULL CHECK (item > 0),
  nota_id text REFERENCES public."PortalInvoice"(id) ON DELETE RESTRICT,
  origem text NOT NULL CHECK (origem IN ('NOTA','MANUAL','DOCUMENTAL')),
  mercado text NOT NULL CHECK (mercado IN ('INTERNO','EXTERNO')),
  atividade text NOT NULL CHECK (btrim(atividade) <> ''),
  anexo smallint NOT NULL CHECK (anexo BETWEEN 1 AND 5),
  tratamento jsonb NOT NULL CHECK (jsonb_typeof(tratamento) = 'object'),
  aliquota numeric(12,8) CHECK (aliquota >= 0 AND aliquota <= 1),
  valor bigint NOT NULL CHECK (valor >= 0),
  hash_origem public.sn_hash NOT NULL,
  CHECK ((origem = 'NOTA') = (nota_id IS NOT NULL)),
  UNIQUE (org_id,carteira_id,apuracao_id,item),
  FOREIGN KEY (org_id,carteira_id,apuracao_id) REFERENCES public.sn_apuracao_local(org_id,carteira_id,id) ON DELETE RESTRICT,
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public.sn_base_mensal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.sn_organizacao(id) ON DELETE RESTRICT,
  carteira_id uuid NOT NULL,
  FOREIGN KEY (org_id, carteira_id) REFERENCES public.sn_carteira(org_id,id) ON DELETE RESTRICT,
  UNIQUE (org_id, carteira_id, id),
  mes public.sn_mes NOT NULL,
  natureza text NOT NULL CHECK (natureza IN ('RECEITA','FOLHA')),
  mercado text NOT NULL CHECK (mercado IN ('INTERNO','EXTERNO','NAO_APLICAVEL')),
  rev bigint NOT NULL CHECK (rev > 0),
  anterior_id uuid,
  cobertura jsonb NOT NULL CHECK (jsonb_typeof(cobertura) = 'array'),
  valor bigint CHECK (valor >= 0),
  estado text NOT NULL CHECK (estado IN ('CONFIRMADA','INCOMPLETA','CONFLITO')),
  fonte text NOT NULL CHECK (fonte IN ('MANUAL','DOCUMENTAL','FS12','CONCILIADA')),
  memoria_fontes jsonb NOT NULL CHECK (jsonb_typeof(memoria_fontes) = 'object'),
  fs12_id text REFERENCES public.apuracao_fs12_revisoes(id) ON DELETE RESTRICT,
  CHECK ((natureza = 'FOLHA') = (mercado = 'NAO_APLICAVEL')),
  CHECK (estado <> 'CONFIRMADA' OR valor IS NOT NULL),
  CHECK ((rev = 1) = (anterior_id IS NULL)),
  CHECK (fs12_id IS NULL OR natureza = 'FOLHA'),
  CHECK (fonte <> 'FS12' OR fs12_id IS NOT NULL),
  UNIQUE (org_id,carteira_id,mes,natureza,mercado,rev),
  UNIQUE (org_id,carteira_id,id,mes,natureza,mercado),
  FOREIGN KEY (org_id,carteira_id,anterior_id,mes,natureza,mercado)
    REFERENCES public.sn_base_mensal(org_id,carteira_id,id,mes,natureza,mercado) ON DELETE RESTRICT,
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public.sn_composicao (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.sn_organizacao(id) ON DELETE RESTRICT,
  carteira_id uuid NOT NULL,
  FOREIGN KEY (org_id, carteira_id) REFERENCES public.sn_carteira(org_id,id) ON DELETE RESTRICT,
  UNIQUE (org_id, carteira_id, id),
  pa public.sn_mes NOT NULL,
  rev bigint NOT NULL CHECK (rev > 0),
  anterior_id uuid,
  matriz_id uuid NOT NULL,
  estado text NOT NULL CHECK (estado IN ('RASCUNHO','FECHADA')),
  manifesto jsonb NOT NULL CHECK (jsonb_typeof(manifesto) = 'object'),
  regra text NOT NULL CHECK (btrim(regra) <> ''),
  memoria jsonb NOT NULL CHECK (jsonb_typeof(memoria) = 'object'),
  totais jsonb NOT NULL CHECK (jsonb_typeof(totais) = 'object'),
  receita_interna bigint CHECK (receita_interna >= 0),
  receita_externa bigint CHECK (receita_externa >= 0),
  hash public.sn_hash NOT NULL,
  CHECK ((rev = 1) = (anterior_id IS NULL)),
  UNIQUE (org_id,carteira_id,pa,rev),
  UNIQUE (org_id,carteira_id,id,pa),
  FOREIGN KEY (org_id,carteira_id,matriz_id) REFERENCES public.sn_vinculo(org_id,carteira_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id,carteira_id,anterior_id,pa)
    REFERENCES public.sn_composicao(org_id,carteira_id,id,pa) ON DELETE RESTRICT,
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public.sn_participante (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.sn_organizacao(id) ON DELETE RESTRICT,
  carteira_id uuid NOT NULL,
  FOREIGN KEY (org_id, carteira_id) REFERENCES public.sn_carteira(org_id,id) ON DELETE RESTRICT,
  UNIQUE (org_id, carteira_id, id),
  pa public.sn_mes NOT NULL,
  composicao_id uuid NOT NULL,
  vinculo_id uuid NOT NULL,
  local_id uuid,
  papel text NOT NULL CHECK (papel IN ('MATRIZ','FILIAL')),
  participacao text NOT NULL CHECK (participacao IN ('INCLUIDO','EXCLUIDO','PENDENTE')),
  motivo text,
  CHECK (participacao <> 'EXCLUIDO' OR nullif(btrim(motivo),'') IS NOT NULL),
  UNIQUE (org_id,carteira_id,composicao_id,vinculo_id),
  FOREIGN KEY (org_id,carteira_id,composicao_id,pa) REFERENCES public.sn_composicao(org_id,carteira_id,id,pa) ON DELETE RESTRICT,
  FOREIGN KEY (org_id,carteira_id,vinculo_id) REFERENCES public.sn_vinculo(org_id,carteira_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id,carteira_id,local_id,vinculo_id,pa)
    REFERENCES public.sn_apuracao_local(org_id,carteira_id,id,vinculo_id,pa) ON DELETE RESTRICT,
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public.sn_insumo (
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.sn_organizacao(id) ON DELETE RESTRICT,
  carteira_id uuid NOT NULL,
  FOREIGN KEY (org_id, carteira_id) REFERENCES public.sn_carteira(org_id,id) ON DELETE RESTRICT,
  UNIQUE (org_id, carteira_id, id),
  composicao_id uuid NOT NULL,
  base_id uuid NOT NULL,
  mes public.sn_mes NOT NULL,
  natureza text NOT NULL CHECK (natureza IN ('RECEITA','FOLHA')),
  mercado text NOT NULL CHECK (mercado IN ('INTERNO','EXTERNO','NAO_APLICAVEL')),
  PRIMARY KEY (org_id,carteira_id,composicao_id,mes,natureza,mercado),
  FOREIGN KEY (org_id,carteira_id,composicao_id) REFERENCES public.sn_composicao(org_id,carteira_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id,carteira_id,base_id,mes,natureza,mercado)
    REFERENCES public.sn_base_mensal(org_id,carteira_id,id,mes,natureza,mercado) ON DELETE RESTRICT,
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public.sn_mandato (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.sn_organizacao(id) ON DELETE RESTRICT,
  carteira_id uuid NOT NULL,
  FOREIGN KEY (org_id, carteira_id) REFERENCES public.sn_carteira(org_id,id) ON DELETE RESTRICT,
  UNIQUE (org_id, carteira_id, id),
  identidade_fiscal public.sn_hash NOT NULL,
  acoes text[] NOT NULL CHECK (cardinality(acoes) > 0 AND acoes <@ ARRAY['CONSULTAR','TRANSMITIR','RETIFICAR']::text[] AND array_position(acoes,NULL) IS NULL),
  pa_inicio public.sn_mes NOT NULL,
  pa_fim public.sn_mes NOT NULL,
  exec_inicio timestamptz NOT NULL,
  exec_fim timestamptz NOT NULL,
  concedente text NOT NULL CHECK (btrim(concedente) <> ''),
  hash_prova public.sn_hash NOT NULL,
  origem_prova text NOT NULL CHECK (btrim(origem_prova) <> ''),
  revogado_em timestamptz,
  motivo_revogacao text,
  versao bigint NOT NULL DEFAULT 1 CHECK (versao > 0),
  CHECK (pa_fim > pa_inicio),
  CHECK (isfinite(exec_inicio) AND isfinite(exec_fim) AND exec_fim > exec_inicio),
  CHECK (revogado_em IS NULL OR (revogado_em >= exec_inicio AND revogado_em <= exec_fim AND nullif(btrim(motivo_revogacao),'') IS NOT NULL)),
  UNIQUE (org_id,carteira_id,id,identidade_fiscal),
  FOREIGN KEY (org_id,carteira_id,identidade_fiscal)
    REFERENCES public.sn_carteira(org_id,id,identidade_fiscal) ON DELETE RESTRICT,
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public.sn_obrigacao (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identidade_fiscal public.sn_hash NOT NULL,
  pa public.sn_mes NOT NULL,
  especie text NOT NULL CHECK (especie = 'PGDAS_D'),
  versao bigint NOT NULL DEFAULT 1 CHECK (versao > 0),
  sequencia_confirmada bigint NOT NULL DEFAULT 0 CHECK (sequencia_confirmada >= 0),
  estado_reserva text NOT NULL DEFAULT 'LIVRE' CHECK (estado_reserva IN ('LIVRE','RESERVADO','ENVIADO','INCERTO')),
  UNIQUE (identidade_fiscal,pa,especie),
  UNIQUE (id,identidade_fiscal,especie,pa),
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public.sn_envio (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.sn_organizacao(id) ON DELETE RESTRICT,
  carteira_id uuid NOT NULL,
  FOREIGN KEY (org_id, carteira_id) REFERENCES public.sn_carteira(org_id,id) ON DELETE RESTRICT,
  UNIQUE (org_id, carteira_id, id),
  identidade_fiscal public.sn_hash NOT NULL,
  especie text NOT NULL CHECK (especie = 'PGDAS_D'),
  pa public.sn_mes NOT NULL,
  obrigacao_id uuid NOT NULL,
  mandato_id uuid NOT NULL,
  composicao_id uuid NOT NULL,
  comando_fs12_id text REFERENCES public.fs12_comandos(id) ON DELETE RESTRICT,
  tipo text NOT NULL CHECK (tipo IN ('ORIGINAL','RETIFICADORA')),
  sequencia_alvo bigint NOT NULL CHECK (sequencia_alvo > 0),
  chave text NOT NULL CHECK (btrim(chave) <> ''),
  hash_payload public.sn_hash NOT NULL,
  estado text NOT NULL CHECK (estado IN ('RESERVADO','ENVIADO','INCERTO','REJEITADO','NAO_RECEBIDO','CONFIRMADO')),
  recibo_tecnico jsonb CHECK (jsonb_typeof(recibo_tecnico) = 'object'),
  prova_conciliacao public.sn_hash,
  versao bigint NOT NULL DEFAULT 1 CHECK (versao > 0),
  CHECK ((tipo = 'ORIGINAL') = (sequencia_alvo = 1)),
  UNIQUE (org_id,carteira_id,chave),
  UNIQUE (org_id,carteira_id,id,obrigacao_id),
  FOREIGN KEY (org_id,carteira_id,identidade_fiscal) REFERENCES public.sn_carteira(org_id,id,identidade_fiscal) ON DELETE RESTRICT,
  FOREIGN KEY (org_id,carteira_id,mandato_id,identidade_fiscal)
    REFERENCES public.sn_mandato(org_id,carteira_id,id,identidade_fiscal) ON DELETE RESTRICT,
  FOREIGN KEY (org_id,carteira_id,composicao_id,pa) REFERENCES public.sn_composicao(org_id,carteira_id,id,pa) ON DELETE RESTRICT,
  FOREIGN KEY (obrigacao_id,identidade_fiscal,especie,pa)
    REFERENCES public.sn_obrigacao(id,identidade_fiscal,especie,pa) ON DELETE RESTRICT,
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public.sn_posicao (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  obrigacao_id uuid NOT NULL REFERENCES public.sn_obrigacao(id) ON DELETE RESTRICT,
  sequencia bigint NOT NULL CHECK (sequencia > 0),
  digest_protocolo public.sn_hash NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('ORIGINAL','RETIFICADORA')),
  CHECK ((tipo = 'ORIGINAL') = (sequencia = 1)),
  UNIQUE (obrigacao_id,sequencia),
  UNIQUE (obrigacao_id,digest_protocolo),
  UNIQUE (id,obrigacao_id),
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public.sn_declaracao (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.sn_organizacao(id) ON DELETE RESTRICT,
  carteira_id uuid NOT NULL,
  FOREIGN KEY (org_id, carteira_id) REFERENCES public.sn_carteira(org_id,id) ON DELETE RESTRICT,
  UNIQUE (org_id, carteira_id, id),
  identidade_fiscal public.sn_hash NOT NULL,
  especie text NOT NULL CHECK (especie = 'PGDAS_D'),
  pa public.sn_mes NOT NULL,
  obrigacao_id uuid NOT NULL,
  posicao_id uuid NOT NULL,
  envio_id uuid,
  matriz_id uuid NOT NULL,
  portal_id text NOT NULL REFERENCES public."PortalClient"(id) ON DELETE RESTRICT,
  empresa_id text NOT NULL REFERENCES public."Company"(id) ON DELETE RESTRICT,
  cnpj_completo text NOT NULL CHECK (public.sn_cnpj_valido(cnpj_completo)),
  origem text NOT NULL CHECK (origem IN ('ENVIO_LOCAL','CONSULTA_OFICIAL','TRANSFERENCIA_COMPROVADA')),
  prova_acesso public.sn_hash NOT NULL,
  protocolo_protegido text NOT NULL CHECK (btrim(protocolo_protegido) <> ''),
  hash_oficial public.sn_hash NOT NULL,
  antecessora_posicao_id uuid,
  CHECK ((origem = 'ENVIO_LOCAL') = (envio_id IS NOT NULL)),
  UNIQUE (org_id,carteira_id,posicao_id),
  UNIQUE (org_id,carteira_id,id,pa,portal_id,empresa_id,cnpj_completo),
  FOREIGN KEY (org_id,carteira_id,identidade_fiscal) REFERENCES public.sn_carteira(org_id,id,identidade_fiscal) ON DELETE RESTRICT,
  FOREIGN KEY (obrigacao_id,identidade_fiscal,especie,pa) REFERENCES public.sn_obrigacao(id,identidade_fiscal,especie,pa) ON DELETE RESTRICT,
  FOREIGN KEY (posicao_id,obrigacao_id) REFERENCES public.sn_posicao(id,obrigacao_id) ON DELETE RESTRICT,
  FOREIGN KEY (antecessora_posicao_id,obrigacao_id) REFERENCES public.sn_posicao(id,obrigacao_id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id,carteira_id,envio_id,obrigacao_id) REFERENCES public.sn_envio(org_id,carteira_id,id,obrigacao_id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id,carteira_id,matriz_id,portal_id,empresa_id,cnpj_completo)
    REFERENCES public.sn_vinculo(org_id,carteira_id,id,portal_id,empresa_id,cnpj_completo) ON DELETE RESTRICT,
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public.sn_documento (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.sn_organizacao(id) ON DELETE RESTRICT,
  carteira_id uuid NOT NULL,
  FOREIGN KEY (org_id, carteira_id) REFERENCES public.sn_carteira(org_id,id) ON DELETE RESTRICT,
  UNIQUE (org_id, carteira_id, id),
  declaracao_id uuid NOT NULL,
  documento_id text NOT NULL REFERENCES public.documents(id) ON DELETE RESTRICT,
  guia_id text REFERENCES public."Guide"(id) ON DELETE RESTRICT,
  pa public.sn_mes NOT NULL,
  portal_id text NOT NULL REFERENCES public."PortalClient"(id) ON DELETE RESTRICT,
  empresa_id text NOT NULL REFERENCES public."Company"(id) ON DELETE RESTRICT,
  cnpj_completo text NOT NULL CHECK (public.sn_cnpj_valido(cnpj_completo)),
  tipo text NOT NULL CHECK (tipo IN ('EXTRATO','RECIBO','DAS','DECLARACAO')),
  rev bigint NOT NULL CHECK (rev > 0),
  anterior_id uuid,
  identificador_oficial text NOT NULL CHECK (btrim(identificador_oficial) <> ''),
  hash public.sn_hash NOT NULL,
  localizacao_protegida text NOT NULL CHECK (btrim(localizacao_protegida) <> ''),
  origem text NOT NULL CHECK (origem IN ('RETORNO_OFICIAL','COPIA_INTERNA_VALIDADA','TRANSFERENCIA_COMPROVADA')),
  validado_em timestamptz NOT NULL,
  prova_validacao public.sn_hash NOT NULL,
  CHECK ((rev = 1) = (anterior_id IS NULL)),
  CHECK (guia_id IS NULL OR tipo = 'DAS'),
  UNIQUE (org_id,carteira_id,declaracao_id,tipo,rev),
  UNIQUE (org_id,carteira_id,declaracao_id,tipo,hash),
  UNIQUE (org_id,carteira_id,id,declaracao_id,tipo),
  FOREIGN KEY (org_id,carteira_id,declaracao_id,pa,portal_id,empresa_id,cnpj_completo)
    REFERENCES public.sn_declaracao(org_id,carteira_id,id,pa,portal_id,empresa_id,cnpj_completo) ON DELETE RESTRICT,
  FOREIGN KEY (org_id,carteira_id,anterior_id,declaracao_id,tipo)
    REFERENCES public.sn_documento(org_id,carteira_id,id,declaracao_id,tipo) ON DELETE RESTRICT,
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);

CREATE TABLE public.sn_evento (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.sn_organizacao(id) ON DELETE RESTRICT,
  carteira_id uuid,
  acao text NOT NULL CHECK (btrim(acao) <> ''),
  tipo text NOT NULL CHECK (btrim(tipo) <> ''),
  chave_interna text NOT NULL CHECK (btrim(chave_interna) <> ''),
  seq bigint NOT NULL CHECK (seq > 0),
  antes_hash public.sn_hash,
  depois_hash public.sn_hash NOT NULL,
  motivo text,
  origem text NOT NULL CHECK (origem IN ('TRIGGER','IMPORTACAO','CONCILIACAO')),
  sistema_origem text,
  chave_origem text,
  revisao_origem text,
  hash_origem public.sn_hash,
  destino uuid,
  CHECK (origem <> 'IMPORTACAO' OR (nullif(btrim(sistema_origem),'') IS NOT NULL AND
    nullif(btrim(chave_origem),'') IS NOT NULL AND nullif(btrim(revisao_origem),'') IS NOT NULL AND hash_origem IS NOT NULL AND destino IS NOT NULL)),
  UNIQUE (org_id,correlacao,acao,seq),
  UNIQUE (org_id,tipo,chave_interna,seq),
  FOREIGN KEY (org_id,carteira_id) REFERENCES public.sn_carteira(org_id,id) ON DELETE RESTRICT,
  autor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  instante timestamptz NOT NULL DEFAULT transaction_timestamp(),
  correlacao uuid NOT NULL,
  hash_fonte text NOT NULL CHECK (hash_fonte ~ '^[0-9a-f]{64}$')
);


CREATE INDEX sn_organizacao_estado_idx ON public.sn_organizacao(estado);
CREATE INDEX sn_membro_usuario_estado_idx ON public.sn_membro(usuario_id,estado);
CREATE INDEX sn_carteira_estado_idx ON public.sn_carteira(org_id,estado);
CREATE INDEX sn_vinculo_cnpj_idx ON public.sn_vinculo(org_id,carteira_id,cnpj_completo);
CREATE INDEX sn_vinculo_portal_idx ON public.sn_vinculo(portal_id);
CREATE INDEX sn_vinculo_empresa_idx ON public.sn_vinculo(empresa_id);
CREATE INDEX sn_local_pa_idx ON public.sn_apuracao_local(org_id,carteira_id,pa,movimento);
CREATE INDEX sn_parcela_nota_idx ON public.sn_parcela(org_id,carteira_id,nota_id);
CREATE INDEX sn_parcela_atividade_idx ON public.sn_parcela(org_id,carteira_id,apuracao_id,atividade,mercado);
CREATE INDEX sn_base_mes_idx ON public.sn_base_mensal(org_id,carteira_id,natureza,mes);
CREATE INDEX sn_composicao_pa_idx ON public.sn_composicao(org_id,carteira_id,pa,estado);
CREATE INDEX sn_participante_vinculo_idx ON public.sn_participante(org_id,carteira_id,vinculo_id,pa);
CREATE UNIQUE INDEX sn_participante_matriz_uq ON public.sn_participante(org_id,carteira_id,composicao_id) WHERE papel = 'MATRIZ' AND participacao = 'INCLUIDO';
CREATE INDEX sn_insumo_base_idx ON public.sn_insumo(org_id,carteira_id,base_id);
CREATE INDEX sn_mandato_identidade_idx ON public.sn_mandato(identidade_fiscal);
CREATE INDEX sn_obrigacao_reserva_idx ON public.sn_obrigacao(estado_reserva);
CREATE UNIQUE INDEX sn_envio_reserva_uq ON public.sn_envio(obrigacao_id) WHERE estado IN ('RESERVADO','ENVIADO','INCERTO');
CREATE INDEX sn_envio_composicao_idx ON public.sn_envio(org_id,carteira_id,composicao_id);
CREATE INDEX sn_envio_mandato_idx ON public.sn_envio(org_id,carteira_id,mandato_id);
CREATE INDEX sn_posicao_instante_idx ON public.sn_posicao(obrigacao_id,instante);
CREATE UNIQUE INDEX sn_posicao_original_uq ON public.sn_posicao(obrigacao_id) WHERE tipo = 'ORIGINAL';
CREATE UNIQUE INDEX sn_declaracao_envio_uq ON public.sn_declaracao(envio_id) WHERE envio_id IS NOT NULL;
CREATE INDEX sn_declaracao_obrigacao_idx ON public.sn_declaracao(org_id,carteira_id,obrigacao_id);
CREATE INDEX sn_documento_guia_idx ON public.sn_documento(org_id,carteira_id,guia_id);
CREATE INDEX sn_documento_arquivo_idx ON public.sn_documento(documento_id);
CREATE INDEX sn_evento_instante_idx ON public.sn_evento(org_id,instante);
CREATE UNIQUE INDEX sn_evento_importacao_uq ON public.sn_evento(org_id,sistema_origem,chave_origem,revisao_origem)
 WHERE origem = 'IMPORTACAO';

-- A verificacao de membro nao consulta a propria policy recursivamente.
CREATE FUNCTION public.sn_membro_ativo(o uuid, escrita boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
 SELECT o::text = nullif(current_setting('altan.org_id',true),'')
 AND EXISTS (
  SELECT 1 FROM public.sn_membro m JOIN public."User" u ON u.id = m.usuario_id
  JOIN public.sn_organizacao g ON g.id = m.org_id
  WHERE m.org_id = o AND m.usuario_id = nullif(current_setting('altan.user_id',true),'')
   AND m.estado = 'ATIVO' AND m.inicio <= transaction_timestamp()
   AND (m.fim IS NULL OR transaction_timestamp() < m.fim)
   AND g.estado = 'ATIVA' AND u.status = 'active' AND u."accountType" = 'FIRM'
   AND (NOT escrita OR m.papel IN ('ADMIN','CONTADOR'))
 )
$$;

CREATE FUNCTION public.sn_acesso_portal(o uuid, p text, escrita boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
 SELECT public.sn_membro_ativo(o,escrita) AND EXISTS (
  SELECT 1 FROM public."CompanyFirmAccess" a
  WHERE a."companyId" = p AND a."userId" = nullif(current_setting('altan.user_id',true),'')
    AND a.status = 'ACTIVE' AND a.role = ANY (
      CASE WHEN escrita THEN ARRAY['FIRM_ADMIN','ACCOUNTANT'] ELSE ARRAY['FIRM_ADMIN','ACCOUNTANT','STAFF'] END)
 )
$$;

CREATE FUNCTION public.sn_acesso_carteira(o uuid, c uuid, escrita boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
 SELECT public.sn_membro_ativo(o,escrita)
 AND EXISTS (SELECT 1 FROM public.sn_carteira k WHERE k.org_id=o AND k.id=c AND k.estado='ATIVA')
 AND EXISTS (SELECT 1 FROM public.sn_vinculo v WHERE v.org_id=o AND v.carteira_id=c)
 AND NOT EXISTS (SELECT 1 FROM public.sn_vinculo v
   WHERE v.org_id=o AND v.carteira_id=c AND NOT public.sn_acesso_portal(o,v.portal_id,escrita))
$$;

-- Advisory locks nao dependem de btree_gist. SERIALIZABLE e obrigatorio:
-- sob snapshot obsoleto, predicate read/write concorrente aborta em vez de admitir sobreposicao.
CREATE FUNCTION public.sn_guardar_linha() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE n jsonb; a jsonb; o uuid; c uuid;
BEGIN
 IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'SN_HISTORICO_IMUTAVEL'; END IF;
 IF current_setting('transaction_isolation') <> 'serializable' THEN
  RAISE EXCEPTION 'SN_TRANSACAO_SERIALIZABLE_OBRIGATORIA';
 END IF;
 n := to_jsonb(NEW);
 IF nullif(current_setting('altan.user_id',true),'') IS NULL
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

CREATE FUNCTION public.sn_validar_identidade() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE raiz_atual text; p record; a jsonb; n jsonb;
BEGIN
 n:=to_jsonb(NEW);
 IF TG_TABLE_NAME='sn_membro' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('sn_membro:'||NEW.org_id||':'||NEW.usuario_id,0));
  IF TG_OP='UPDATE' AND (to_jsonb(NEW)-ARRAY['fim','estado','versao','autor_id','instante','correlacao','hash_fonte'])
    IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['fim','estado','versao','autor_id','instante','correlacao','hash_fonte']) THEN
   RAISE EXCEPTION 'SN_VINCULO_IMUTAVEL';
  END IF;
  IF EXISTS (SELECT 1 FROM public.sn_membro m WHERE m.org_id=NEW.org_id AND m.usuario_id=NEW.usuario_id
      AND m.id<>NEW.id AND tstzrange(m.inicio,m.fim,'[)') && tstzrange(NEW.inicio,NEW.fim,'[)')) THEN
   RAISE EXCEPTION 'SN_CONFLITO_DE_VIGENCIA';
  END IF;
 ELSIF TG_TABLE_NAME='sn_carteira' THEN
  IF TG_OP='UPDATE' AND (NEW.raiz,NEW.identidade_fiscal,NEW.prova_titularidade,NEW.origem_titularidade)
    IS DISTINCT FROM (OLD.raiz,OLD.identidade_fiscal,OLD.prova_titularidade,OLD.origem_titularidade) THEN
   RAISE EXCEPTION 'SN_TITULAR_IMUTAVEL';
  END IF;
 ELSIF TG_TABLE_NAME='sn_vinculo' THEN
  -- Locks globais de portal e raiz protegem contra portal compartilhado e matriz dupla.
  PERFORM pg_advisory_xact_lock(hashtextextended('sn_portal:'||NEW.portal_id,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('sn_carteira:'||NEW.carteira_id,0));
  SELECT k.raiz INTO STRICT raiz_atual FROM public.sn_carteira k WHERE k.org_id=NEW.org_id AND k.id=NEW.carteira_id;
  SELECT pc."companyId",pc.cnpj AS portal_cnpj,co.cnpj AS empresa_cnpj INTO p
   FROM public."PortalClient" pc JOIN public."Company" co ON co.id=pc."companyId"
   WHERE pc.id=NEW.portal_id AND co.id=NEW.empresa_id FOR SHARE OF pc,co;
  IF NOT FOUND OR left(NEW.cnpj_completo,8)<>raiz_atual
    OR regexp_replace(p.portal_cnpj,'[^0-9]','','g')<>NEW.cnpj_completo
    OR regexp_replace(p.empresa_cnpj,'[^0-9]','','g')<>NEW.cnpj_completo THEN
   RAISE EXCEPTION 'SN_TITULARIDADE_INVALIDA';
  END IF;
  IF TG_OP='UPDATE' AND (n-ARRAY['fim','versao','autor_id','instante','correlacao','hash_fonte'])
    IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['fim','versao','autor_id','instante','correlacao','hash_fonte']) THEN
   RAISE EXCEPTION 'SN_VINCULO_IMUTAVEL';
  END IF;
  IF TG_OP='UPDATE' THEN
   IF (OLD.fim IS NOT NULL AND (NEW.fim IS NULL OR NEW.fim>OLD.fim))
    OR EXISTS (SELECT 1 FROM public.sn_apuracao_local l WHERE l.vinculo_id=NEW.id
      AND NOT (daterange(NEW.inicio,NEW.fim,'[)') @> l.pa::date))
    OR EXISTS (SELECT 1 FROM public.sn_participante p WHERE p.vinculo_id=NEW.id
      AND NOT (daterange(NEW.inicio,NEW.fim,'[)') @> p.pa::date)) THEN
    RAISE EXCEPTION 'SN_VIGENCIA_HISTORICA_PROTEGIDA';
   END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.sn_vinculo v WHERE v.id<>NEW.id AND
    ((v.portal_id=NEW.portal_id AND v.org_id<>NEW.org_id) OR
    (v.org_id=NEW.org_id AND daterange(v.inicio,v.fim,'[)') && daterange(NEW.inicio,NEW.fim,'[)')
     AND (v.cnpj_completo=NEW.cnpj_completo OR
      (v.carteira_id=NEW.carteira_id AND v.papel='MATRIZ' AND NEW.papel='MATRIZ'))))) THEN
   RAISE EXCEPTION 'SN_CONFLITO_DE_TITULARIDADE';
  END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.sn_validar_revisao() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE r bigint; pred uuid; filtro text; a jsonb; pai text; pid uuid; tx text;
BEGIN
 a:=to_jsonb(NEW);
 IF TG_TABLE_NAME IN ('sn_apuracao_local','sn_base_mensal','sn_composicao','sn_documento') THEN
  filtro := CASE TG_TABLE_NAME
   WHEN 'sn_apuracao_local' THEN format('vinculo_id=%L AND pa=%L',a->>'vinculo_id',a->>'pa')
   WHEN 'sn_base_mensal' THEN format('mes=%L AND natureza=%L AND mercado=%L',a->>'mes',a->>'natureza',a->>'mercado')
   WHEN 'sn_composicao' THEN format('pa=%L',a->>'pa')
   ELSE format('declaracao_id=%L AND tipo=%L',a->>'declaracao_id',a->>'tipo') END;
  PERFORM pg_advisory_xact_lock(hashtextextended(TG_TABLE_NAME||':'||NEW.org_id||':'||NEW.carteira_id||':'||filtro,0));
  EXECUTE format('SELECT rev,id FROM public.%I WHERE org_id=$1 AND carteira_id=$2 AND %s ORDER BY rev DESC LIMIT 1',TG_TABLE_NAME,filtro)
   INTO r,pred USING NEW.org_id,NEW.carteira_id;
  IF NEW.rev <> coalesce(r,0)+1 OR NEW.anterior_id IS DISTINCT FROM pred THEN
   RAISE EXCEPTION 'SN_REVISAO_OBSOLETA';
  END IF;
 ELSIF TG_TABLE_NAME IN ('sn_parcela','sn_participante','sn_insumo') THEN
  pai:=CASE WHEN TG_TABLE_NAME='sn_parcela' THEN 'sn_apuracao_local' ELSE 'sn_composicao' END;
  pid:=coalesce((a->>'apuracao_id')::uuid,(a->>'composicao_id')::uuid);
  EXECUTE format('SELECT xmin::text FROM public.%I WHERE org_id=$1 AND carteira_id=$2 AND id=$3',pai)
   INTO tx USING NEW.org_id,NEW.carteira_id,pid;
  IF tx IS DISTINCT FROM (pg_current_xact_id()::text::xid)::text THEN
   RAISE EXCEPTION 'SN_REVISAO_SELADA';
  END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.sn_validar_fontes() RETURNS trigger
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
     OR NOT public.sn_acesso_portal(NEW.org_id,NEW.portal_id,true) THEN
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
     AND x.tipo='DAS' AND x.guia_id IS NOT NULL AND x.guia_id<>NEW.guia_id) THEN
    RAISE EXCEPTION 'SN_DAS_CONTABILIZAVEL_UNICO';
   END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;

-- Arbitro: unico lock de identidade em mandato/reserva/posicao, antes de locks locais.
-- Nenhum administrador de carteira possui acesso direto a estas portas.
CREATE FUNCTION public.sn_arbitrar() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE ident text; o public.sn_obrigacao; m public.sn_mandato; c public.sn_composicao;
 v public.sn_vinculo; anterior public.sn_posicao; atual public.sn_posicao;
BEGIN
 IF TG_TABLE_NAME='sn_posicao' THEN
  SELECT identidade_fiscal INTO STRICT ident FROM public.sn_obrigacao WHERE id=NEW.obrigacao_id;
 ELSE ident:=NEW.identidade_fiscal; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sn_arbitro:'||ident,0));
 IF TG_TABLE_NAME='sn_mandato' THEN
  IF TG_OP='UPDATE' THEN
   IF (to_jsonb(NEW)-ARRAY['revogado_em','motivo_revogacao','versao','autor_id','instante','correlacao','hash_fonte'])
     IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['revogado_em','motivo_revogacao','versao','autor_id','instante','correlacao','hash_fonte'])
     OR OLD.revogado_em IS NOT NULL OR NEW.revogado_em IS NULL THEN RAISE EXCEPTION 'SN_MANDATO_IMUTAVEL'; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.sn_envio e WHERE e.identidade_fiscal=ident AND e.estado IN ('RESERVADO','ENVIADO','INCERTO')
    AND daterange(NEW.pa_inicio,NEW.pa_fim,'[)') @> e.pa::date) THEN RAISE EXCEPTION 'SN_CONFLITO_DE_COORDENACAO'; END IF;
  IF NEW.acoes && ARRAY['TRANSMITIR','RETIFICAR']::text[] AND EXISTS (
   SELECT 1 FROM public.sn_mandato x WHERE x.id<>NEW.id AND x.identidade_fiscal=ident
    AND x.acoes && ARRAY['TRANSMITIR','RETIFICAR']::text[]
    AND daterange(x.pa_inicio,x.pa_fim,'[)') && daterange(NEW.pa_inicio,NEW.pa_fim,'[)')
    AND tstzrange(x.exec_inicio,least(x.exec_fim,x.revogado_em),'[)')
      && tstzrange(NEW.exec_inicio,least(NEW.exec_fim,NEW.revogado_em),'[)')
  ) THEN RAISE EXCEPTION 'SN_CONFLITO_DE_COORDENACAO'; END IF;
 ELSIF TG_TABLE_NAME='sn_obrigacao' THEN
  IF TG_OP='UPDATE' AND (NEW.identidade_fiscal,NEW.pa,NEW.especie)
    IS DISTINCT FROM (OLD.identidade_fiscal,OLD.pa,OLD.especie) THEN RAISE EXCEPTION 'SN_OBRIGACAO_IMUTAVEL'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sn_mandato x WHERE x.identidade_fiscal=ident
   AND daterange(x.pa_inicio,x.pa_fim,'[)') @> NEW.pa::date) THEN RAISE EXCEPTION 'SN_MANDATO_AUSENTE'; END IF;
 ELSIF TG_TABLE_NAME='sn_envio' THEN
  SELECT * INTO STRICT o FROM public.sn_obrigacao WHERE id=NEW.obrigacao_id FOR UPDATE;
  SELECT * INTO STRICT m FROM public.sn_mandato WHERE id=NEW.mandato_id FOR UPDATE;
  SELECT * INTO STRICT c FROM public.sn_composicao WHERE id=NEW.composicao_id AND org_id=NEW.org_id AND carteira_id=NEW.carteira_id FOR SHARE;
  IF TG_OP='UPDATE' THEN
   IF (to_jsonb(NEW)-ARRAY['estado','recibo_tecnico','prova_conciliacao','versao','autor_id','instante','correlacao','hash_fonte'])
    IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['estado','recibo_tecnico','prova_conciliacao','versao','autor_id','instante','correlacao','hash_fonte']) THEN
    RAISE EXCEPTION 'SN_INTENTO_IMUTAVEL';
   END IF;
   IF OLD.estado IN ('REJEITADO','NAO_RECEBIDO','CONFIRMADO')
      OR NEW.estado=OLD.estado OR NEW.estado='RESERVADO'
      OR (OLD.estado='INCERTO' AND NEW.estado NOT IN ('REJEITADO','NAO_RECEBIDO','CONFIRMADO'))
      OR (NEW.estado IN ('REJEITADO','NAO_RECEBIDO','CONFIRMADO') AND NEW.prova_conciliacao IS NULL) THEN
    RAISE EXCEPTION 'SN_TRANSICAO_SEM_PROVA';
   END IF;
  ELSIF NEW.estado<>'RESERVADO' THEN RAISE EXCEPTION 'SN_RESERVA_INICIAL_INVALIDA';
  END IF;
  IF TG_OP='INSERT' OR NEW.estado='ENVIADO' THEN
   IF NOT public.sn_acesso_carteira(NEW.org_id,NEW.carteira_id,true)
     OR NOT (daterange(m.pa_inicio,m.pa_fim,'[)') @> NEW.pa::date)
     OR NOT (tstzrange(m.exec_inicio,least(m.exec_fim,m.revogado_em),'[)') @> transaction_timestamp())
     OR NOT (CASE NEW.tipo WHEN 'ORIGINAL' THEN 'TRANSMITIR' ELSE 'RETIFICAR' END = ANY(m.acoes))
     OR c.estado<>'FECHADA' OR NEW.sequencia_alvo<>o.sequencia_confirmada+1 THEN
    RAISE EXCEPTION 'SN_DESPACHO_INELEGIVEL';
   END IF;
   SELECT * INTO STRICT v FROM public.sn_vinculo WHERE id=c.matriz_id;
   IF v.papel<>'MATRIZ' OR NOT (daterange(v.inicio,v.fim,'[)') @> NEW.pa::date) THEN RAISE EXCEPTION 'SN_MATRIZ_INVALIDA'; END IF;
   IF EXISTS (SELECT 1 FROM public.sn_participante p
     JOIN public.sn_vinculo x ON x.id=p.vinculo_id
     LEFT JOIN public."PortalClient" pc ON pc.id=x.portal_id AND pc."companyId"=x.empresa_id
     LEFT JOIN public."Company" co ON co.id=x.empresa_id
     WHERE p.composicao_id=c.id AND (pc.id IS NULL OR co.id IS NULL
       OR regexp_replace(pc.cnpj,'[^0-9]','','g') IS DISTINCT FROM x.cnpj_completo
       OR regexp_replace(co.cnpj,'[^0-9]','','g') IS DISTINCT FROM x.cnpj_completo)) THEN
    RAISE EXCEPTION 'SN_TITULARIDADE_ALTERADA';
   END IF;
   IF EXISTS (SELECT 1 FROM public.sn_composicao x WHERE x.org_id=c.org_id AND x.carteira_id=c.carteira_id AND x.pa=c.pa AND x.rev>c.rev)
    OR EXISTS (SELECT 1 FROM public.sn_participante p JOIN public.sn_apuracao_local l ON l.id=p.local_id
      JOIN public.sn_apuracao_local nova ON nova.org_id=l.org_id AND nova.carteira_id=l.carteira_id AND nova.vinculo_id=l.vinculo_id AND nova.pa=l.pa AND nova.rev>l.rev
      WHERE p.composicao_id=c.id)
    OR EXISTS (SELECT 1 FROM public.sn_insumo i JOIN public.sn_base_mensal b ON b.id=i.base_id
      JOIN public.sn_base_mensal nova ON nova.org_id=b.org_id AND nova.carteira_id=b.carteira_id AND nova.mes=b.mes AND nova.natureza=b.natureza AND nova.mercado=b.mercado AND nova.rev>b.rev
      WHERE i.composicao_id=c.id) THEN RAISE EXCEPTION 'SN_REVISAO_OBSOLETA'; END IF;
   IF NEW.comando_fs12_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.fs12_comandos f
     WHERE f.id=NEW.comando_fs12_id AND f."portalClientId"=v.portal_id AND f."companyId"=v.empresa_id AND f.cnpj=v.cnpj_completo AND f.competencia=to_char(NEW.pa,'YYYY-MM')) THEN
    RAISE EXCEPTION 'SN_COMANDO_FS12_INCOMPATIVEL';
   END IF;
  END IF;
 ELSIF TG_TABLE_NAME='sn_posicao' THEN
  SELECT * INTO STRICT o FROM public.sn_obrigacao WHERE id=NEW.obrigacao_id FOR UPDATE;
  IF NEW.sequencia<>o.sequencia_confirmada+1 THEN RAISE EXCEPTION 'SN_SEQUENCIA_INVALIDA'; END IF;
 ELSIF TG_TABLE_NAME='sn_declaracao' THEN
  SELECT * INTO STRICT atual FROM public.sn_posicao WHERE id=NEW.posicao_id;
  SELECT * INTO STRICT v FROM public.sn_vinculo WHERE id=NEW.matriz_id;
  IF v.papel<>'MATRIZ' OR NOT (daterange(v.inicio,v.fim,'[)') @> NEW.pa::date)
     OR NOT public.sn_acesso_carteira(NEW.org_id,NEW.carteira_id,true) THEN RAISE EXCEPTION 'SN_CUSTODIA_INELEGIVEL'; END IF;
  IF atual.sequencia=1 AND NEW.antecessora_posicao_id IS NOT NULL THEN RAISE EXCEPTION 'SN_ANTECESSORA_INVALIDA'; END IF;
  IF atual.sequencia>1 THEN
   SELECT * INTO anterior FROM public.sn_posicao WHERE id=NEW.antecessora_posicao_id AND obrigacao_id=NEW.obrigacao_id;
   IF NOT FOUND OR anterior.sequencia<>atual.sequencia-1 THEN RAISE EXCEPTION 'SN_ANTECESSORA_INVALIDA'; END IF;
  END IF;
  IF NEW.envio_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.sn_envio e WHERE e.id=NEW.envio_id
    AND e.estado='CONFIRMADO' AND e.sequencia_alvo=atual.sequencia) THEN RAISE EXCEPTION 'SN_ENVIO_NAO_CONFIRMADO'; END IF;
 END IF;
 RETURN NEW;
END $$;

-- Projecao central conferida no COMMIT; nao pode divergir do historico/reserva.
CREATE FUNCTION public.sn_conferir_arbitro() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE oid uuid; o public.sn_obrigacao; s bigint; e text;
BEGIN
 oid:=CASE WHEN TG_TABLE_NAME='sn_obrigacao' THEN NEW.id ELSE (to_jsonb(NEW)->>'obrigacao_id')::uuid END;
 SELECT * INTO STRICT o FROM public.sn_obrigacao WHERE id=oid;
 SELECT coalesce(max(sequencia),0) INTO s FROM public.sn_posicao WHERE obrigacao_id=oid;
 SELECT estado INTO e FROM public.sn_envio WHERE obrigacao_id=oid AND estado IN ('RESERVADO','ENVIADO','INCERTO');
 IF o.sequencia_confirmada<>s OR o.estado_reserva<>coalesce(e,'LIVRE')
  OR EXISTS (SELECT 1 FROM public.sn_envio x WHERE x.obrigacao_id=oid AND x.estado='CONFIRMADO'
      AND NOT EXISTS (SELECT 1 FROM public.sn_posicao p WHERE p.obrigacao_id=oid AND p.sequencia=x.sequencia_alvo)) THEN
  RAISE EXCEPTION 'SN_POSICAO_INCONSISTENTE';
 END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION public.sn_conferir_composicao() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE c public.sn_composicao; apuracao_local public.sn_apuracao_local; cid uuid; ri numeric; re numeric;
BEGIN
 IF TG_TABLE_NAME IN ('sn_apuracao_local','sn_parcela') THEN
  cid:=CASE WHEN TG_TABLE_NAME='sn_apuracao_local' THEN NEW.id ELSE (to_jsonb(NEW)->>'apuracao_id')::uuid END;
  SELECT * INTO STRICT apuracao_local FROM public.sn_apuracao_local WHERE id=cid;
  IF apuracao_local.suficiencia='COMPLETA' THEN
   SELECT coalesce(sum(valor) FILTER (WHERE mercado='INTERNO'),0),coalesce(sum(valor) FILTER (WHERE mercado='EXTERNO'),0)
    INTO ri,re FROM public.sn_parcela WHERE apuracao_id=cid;
   IF ri IS DISTINCT FROM apuracao_local.receita_interna::numeric OR re IS DISTINCT FROM apuracao_local.receita_externa::numeric THEN RAISE EXCEPTION 'SN_RATEIO_INTEGRAL_INVALIDO'; END IF;
  END IF;
  RETURN NULL;
 END IF;
 cid:=CASE WHEN TG_TABLE_NAME='sn_composicao' THEN NEW.id ELSE (to_jsonb(NEW)->>'composicao_id')::uuid END;
 SELECT * INTO STRICT c FROM public.sn_composicao WHERE id=cid;
 IF EXISTS (SELECT 1 FROM public.sn_participante p JOIN public.sn_vinculo v ON v.id=p.vinculo_id
   WHERE p.composicao_id=cid AND (p.papel<>v.papel OR NOT (daterange(v.inicio,v.fim,'[)') @> c.pa::date))) THEN
  RAISE EXCEPTION 'SN_PARTICIPANTE_INVALIDO';
 END IF;
 IF c.estado='RASCUNHO' THEN RETURN NULL; END IF;
 IF NOT public.sn_acesso_carteira(c.org_id,c.carteira_id,true) OR
  (SELECT count(*) FROM public.sn_participante p WHERE p.composicao_id=cid AND p.vinculo_id=c.matriz_id AND p.papel='MATRIZ' AND p.participacao='INCLUIDO')<>1
  OR EXISTS (SELECT 1 FROM public.sn_vinculo v WHERE v.org_id=c.org_id AND v.carteira_id=c.carteira_id
   AND daterange(v.inicio,v.fim,'[)') @> c.pa::date
   AND NOT EXISTS (SELECT 1 FROM public.sn_participante p WHERE p.composicao_id=cid AND p.vinculo_id=v.id))
  OR EXISTS (SELECT 1 FROM public.sn_participante p LEFT JOIN public.sn_apuracao_local l ON l.id=p.local_id
   WHERE p.composicao_id=cid AND (p.participacao='PENDENTE' OR
    (p.participacao='INCLUIDO' AND (l.id IS NULL OR l.suficiencia<>'COMPLETA')))) THEN
  RAISE EXCEPTION 'SN_COMPOSICAO_INCOMPLETA';
 END IF;
 SELECT coalesce(sum(l.receita_interna),0),coalesce(sum(l.receita_externa),0) INTO ri,re
  FROM public.sn_participante p JOIN public.sn_apuracao_local l ON l.id=p.local_id
  WHERE p.composicao_id=cid AND p.participacao='INCLUIDO';
 IF ri IS DISTINCT FROM c.receita_interna::numeric OR re IS DISTINCT FROM c.receita_externa::numeric THEN
  RAISE EXCEPTION 'SN_TOTAIS_DIVERGENTES';
 END IF;
 -- O manifesto enumera dimensoes exigidas pela politica do motor, sem recalcula-la no SQL.
 IF jsonb_typeof(c.manifesto->'insumos') IS DISTINCT FROM 'array'
   OR (c.manifesto->>'prova_politica') IS NULL OR (c.manifesto->>'prova_politica') !~ '^[0-9a-f]{64}$' THEN
  RAISE EXCEPTION 'SN_JANELA_NAO_COMPROVADA';
 END IF;
 IF EXISTS (
  SELECT 1 FROM jsonb_to_recordset(c.manifesto->'insumos') AS x(mes date,natureza text,mercado text)
   WHERE NOT EXISTS (SELECT 1 FROM public.sn_insumo i JOIN public.sn_base_mensal b ON b.id=i.base_id
    WHERE i.composicao_id=cid AND i.mes=x.mes AND i.natureza=x.natureza AND i.mercado=x.mercado AND b.estado='CONFIRMADA')
 ) OR EXISTS (
  SELECT 1 FROM public.sn_insumo i WHERE i.composicao_id=cid AND NOT EXISTS (
   SELECT 1 FROM jsonb_to_recordset(c.manifesto->'insumos') AS x(mes date,natureza text,mercado text)
    WHERE i.mes=x.mes AND i.natureza=x.natureza AND i.mercado=x.mercado)
 ) THEN RAISE EXCEPTION 'SN_COBERTURA_INCOMPLETA'; END IF;
 RETURN NULL;
END $$;

-- Hash SHA256 nativo do PostgreSQL, sem pgcrypto. Auditoria nao guarda payload fiscal.
CREATE FUNCTION public.sn_auditar() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE n jsonb:=to_jsonb(NEW); a jsonb; o uuid; c uuid; seq bigint; tipo_evento text:=TG_TABLE_NAME;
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
 INSERT INTO public.sn_evento(org_id,carteira_id,acao,tipo,chave_interna,seq,antes_hash,depois_hash,
    origem,autor_id,correlacao,hash_fonte)
 VALUES(o,c,TG_OP||':'||tipo_evento||':'||NEW.id,tipo_evento,NEW.id::text,seq,
    CASE WHEN a IS NULL THEN NULL ELSE encode(sha256(convert_to(a::text,'UTF8')),'hex') END,
    encode(sha256(convert_to(n::text,'UTF8')),'hex'),'TRIGGER',NEW.autor_id,NEW.correlacao,NEW.hash_fonte);
 RETURN NULL;
END $$;

ALTER TABLE public.sn_organizacao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_organizacao FROM PUBLIC;
CREATE POLICY sn_organizacao_ler ON public.sn_organizacao FOR SELECT USING (public.sn_membro_ativo(id));
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_organizacao
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();
CREATE TRIGGER sn_90_auditar AFTER INSERT OR UPDATE ON public.sn_organizacao
 FOR EACH ROW EXECUTE FUNCTION public.sn_auditar();

ALTER TABLE public.sn_membro ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_membro FROM PUBLIC;
CREATE POLICY sn_membro_ler ON public.sn_membro FOR SELECT USING (public.sn_membro_ativo(org_id));
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_membro
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();
CREATE TRIGGER sn_90_auditar AFTER INSERT OR UPDATE ON public.sn_membro
 FOR EACH ROW EXECUTE FUNCTION public.sn_auditar();

ALTER TABLE public.sn_carteira ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_carteira FROM PUBLIC;
CREATE POLICY sn_carteira_ler ON public.sn_carteira FOR SELECT USING (public.sn_acesso_carteira(org_id,id));
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_carteira
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();
CREATE TRIGGER sn_90_auditar AFTER INSERT OR UPDATE ON public.sn_carteira
 FOR EACH ROW EXECUTE FUNCTION public.sn_auditar();

ALTER TABLE public.sn_vinculo ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_vinculo FROM PUBLIC;
CREATE POLICY sn_vinculo_ler ON public.sn_vinculo FOR SELECT USING (public.sn_acesso_portal(org_id,portal_id));
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_vinculo
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();
CREATE TRIGGER sn_90_auditar AFTER INSERT OR UPDATE ON public.sn_vinculo
 FOR EACH ROW EXECUTE FUNCTION public.sn_auditar();

ALTER TABLE public.sn_apuracao_local ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_apuracao_local FROM PUBLIC;
ALTER TABLE public.sn_apuracao_local FORCE ROW LEVEL SECURITY;
CREATE POLICY sn_apuracao_local_ler ON public.sn_apuracao_local FOR SELECT USING (EXISTS (SELECT 1 FROM public.sn_vinculo v WHERE v.id=vinculo_id AND v.org_id=sn_apuracao_local.org_id AND v.carteira_id=sn_apuracao_local.carteira_id AND public.sn_acesso_portal(v.org_id,v.portal_id)));
CREATE POLICY sn_apuracao_local_incluir ON public.sn_apuracao_local FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM public.sn_vinculo v WHERE v.id=vinculo_id AND v.org_id=sn_apuracao_local.org_id AND v.carteira_id=sn_apuracao_local.carteira_id AND public.sn_acesso_portal(v.org_id,v.portal_id,true)));
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_apuracao_local
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();
CREATE TRIGGER sn_90_auditar AFTER INSERT OR UPDATE ON public.sn_apuracao_local
 FOR EACH ROW EXECUTE FUNCTION public.sn_auditar();

ALTER TABLE public.sn_parcela ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_parcela FROM PUBLIC;
ALTER TABLE public.sn_parcela FORCE ROW LEVEL SECURITY;
CREATE POLICY sn_parcela_ler ON public.sn_parcela FOR SELECT USING (EXISTS (SELECT 1 FROM public.sn_apuracao_local l WHERE l.id=apuracao_id AND l.org_id=sn_parcela.org_id AND l.carteira_id=sn_parcela.carteira_id));
CREATE POLICY sn_parcela_incluir ON public.sn_parcela FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM public.sn_apuracao_local l WHERE l.id=apuracao_id AND l.org_id=sn_parcela.org_id AND l.carteira_id=sn_parcela.carteira_id) AND public.sn_membro_ativo(org_id,true));
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_parcela
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();
CREATE TRIGGER sn_90_auditar AFTER INSERT OR UPDATE ON public.sn_parcela
 FOR EACH ROW EXECUTE FUNCTION public.sn_auditar();

ALTER TABLE public.sn_base_mensal ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_base_mensal FROM PUBLIC;
ALTER TABLE public.sn_base_mensal FORCE ROW LEVEL SECURITY;
CREATE POLICY sn_base_mensal_ler ON public.sn_base_mensal FOR SELECT USING (public.sn_acesso_carteira(org_id,carteira_id));
CREATE POLICY sn_base_mensal_incluir ON public.sn_base_mensal FOR INSERT WITH CHECK (public.sn_acesso_carteira(org_id,carteira_id,true));
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_base_mensal
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();
CREATE TRIGGER sn_90_auditar AFTER INSERT OR UPDATE ON public.sn_base_mensal
 FOR EACH ROW EXECUTE FUNCTION public.sn_auditar();

ALTER TABLE public.sn_composicao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_composicao FROM PUBLIC;
ALTER TABLE public.sn_composicao FORCE ROW LEVEL SECURITY;
CREATE POLICY sn_composicao_ler ON public.sn_composicao FOR SELECT USING (public.sn_acesso_carteira(org_id,carteira_id));
CREATE POLICY sn_composicao_incluir ON public.sn_composicao FOR INSERT WITH CHECK (public.sn_acesso_carteira(org_id,carteira_id,true));
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_composicao
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();
CREATE TRIGGER sn_90_auditar AFTER INSERT OR UPDATE ON public.sn_composicao
 FOR EACH ROW EXECUTE FUNCTION public.sn_auditar();

ALTER TABLE public.sn_participante ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_participante FROM PUBLIC;
ALTER TABLE public.sn_participante FORCE ROW LEVEL SECURITY;
CREATE POLICY sn_participante_ler ON public.sn_participante FOR SELECT USING (public.sn_acesso_carteira(org_id,carteira_id));
CREATE POLICY sn_participante_incluir ON public.sn_participante FOR INSERT WITH CHECK (public.sn_acesso_carteira(org_id,carteira_id,true));
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_participante
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();
CREATE TRIGGER sn_90_auditar AFTER INSERT OR UPDATE ON public.sn_participante
 FOR EACH ROW EXECUTE FUNCTION public.sn_auditar();

ALTER TABLE public.sn_insumo ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_insumo FROM PUBLIC;
ALTER TABLE public.sn_insumo FORCE ROW LEVEL SECURITY;
CREATE POLICY sn_insumo_ler ON public.sn_insumo FOR SELECT USING (public.sn_acesso_carteira(org_id,carteira_id));
CREATE POLICY sn_insumo_incluir ON public.sn_insumo FOR INSERT WITH CHECK (public.sn_acesso_carteira(org_id,carteira_id,true));
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_insumo
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();
CREATE TRIGGER sn_90_auditar AFTER INSERT OR UPDATE ON public.sn_insumo
 FOR EACH ROW EXECUTE FUNCTION public.sn_auditar();

ALTER TABLE public.sn_mandato ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_mandato FROM PUBLIC;
CREATE POLICY sn_mandato_ler ON public.sn_mandato FOR SELECT USING (public.sn_acesso_carteira(org_id,carteira_id));
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_mandato
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();
CREATE TRIGGER sn_90_auditar AFTER INSERT OR UPDATE ON public.sn_mandato
 FOR EACH ROW EXECUTE FUNCTION public.sn_auditar();

ALTER TABLE public.sn_obrigacao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_obrigacao FROM PUBLIC;
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_obrigacao
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();
CREATE TRIGGER sn_90_auditar AFTER INSERT OR UPDATE ON public.sn_obrigacao
 FOR EACH ROW EXECUTE FUNCTION public.sn_auditar();

ALTER TABLE public.sn_envio ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_envio FROM PUBLIC;
CREATE POLICY sn_envio_ler ON public.sn_envio FOR SELECT USING (public.sn_acesso_carteira(org_id,carteira_id));
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_envio
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();
CREATE TRIGGER sn_90_auditar AFTER INSERT OR UPDATE ON public.sn_envio
 FOR EACH ROW EXECUTE FUNCTION public.sn_auditar();

ALTER TABLE public.sn_posicao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_posicao FROM PUBLIC;
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_posicao
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();
CREATE TRIGGER sn_90_auditar AFTER INSERT OR UPDATE ON public.sn_posicao
 FOR EACH ROW EXECUTE FUNCTION public.sn_auditar();

ALTER TABLE public.sn_declaracao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_declaracao FROM PUBLIC;
CREATE POLICY sn_declaracao_ler ON public.sn_declaracao FOR SELECT USING (public.sn_acesso_carteira(org_id,carteira_id));
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_declaracao
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();
CREATE TRIGGER sn_90_auditar AFTER INSERT OR UPDATE ON public.sn_declaracao
 FOR EACH ROW EXECUTE FUNCTION public.sn_auditar();

ALTER TABLE public.sn_documento ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_documento FROM PUBLIC;
CREATE POLICY sn_documento_ler ON public.sn_documento FOR SELECT USING (public.sn_acesso_carteira(org_id,carteira_id));
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_documento
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();
CREATE TRIGGER sn_90_auditar AFTER INSERT OR UPDATE ON public.sn_documento
 FOR EACH ROW EXECUTE FUNCTION public.sn_auditar();

ALTER TABLE public.sn_evento ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sn_evento FROM PUBLIC;
CREATE POLICY sn_evento_ler ON public.sn_evento FOR SELECT USING (public.sn_membro_ativo(org_id) AND EXISTS (SELECT 1 FROM public.sn_membro m WHERE m.org_id=sn_evento.org_id AND m.usuario_id=current_setting('altan.user_id',true) AND m.papel IN ('ADMIN','AUDITOR') AND m.estado='ATIVO' AND m.inicio<=transaction_timestamp() AND (m.fim IS NULL OR transaction_timestamp()<m.fim)) AND (carteira_id IS NULL OR public.sn_acesso_carteira(org_id,carteira_id)));
CREATE TRIGGER sn_00_guardar BEFORE INSERT OR UPDATE OR DELETE ON public.sn_evento
 FOR EACH ROW EXECUTE FUNCTION public.sn_guardar_linha();

CREATE TRIGGER sn_10_identidade BEFORE INSERT OR UPDATE ON public.sn_membro FOR EACH ROW EXECUTE FUNCTION public.sn_validar_identidade();

CREATE TRIGGER sn_10_identidade BEFORE INSERT OR UPDATE ON public.sn_carteira FOR EACH ROW EXECUTE FUNCTION public.sn_validar_identidade();

CREATE TRIGGER sn_10_identidade BEFORE INSERT OR UPDATE ON public.sn_vinculo FOR EACH ROW EXECUTE FUNCTION public.sn_validar_identidade();

CREATE TRIGGER sn_20_revisao BEFORE INSERT ON public.sn_apuracao_local FOR EACH ROW EXECUTE FUNCTION public.sn_validar_revisao();

CREATE TRIGGER sn_20_revisao BEFORE INSERT ON public.sn_base_mensal FOR EACH ROW EXECUTE FUNCTION public.sn_validar_revisao();

CREATE TRIGGER sn_20_revisao BEFORE INSERT ON public.sn_composicao FOR EACH ROW EXECUTE FUNCTION public.sn_validar_revisao();

CREATE TRIGGER sn_20_revisao BEFORE INSERT ON public.sn_documento FOR EACH ROW EXECUTE FUNCTION public.sn_validar_revisao();

CREATE TRIGGER sn_20_revisao BEFORE INSERT ON public.sn_parcela FOR EACH ROW EXECUTE FUNCTION public.sn_validar_revisao();

CREATE TRIGGER sn_20_revisao BEFORE INSERT ON public.sn_participante FOR EACH ROW EXECUTE FUNCTION public.sn_validar_revisao();

CREATE TRIGGER sn_20_revisao BEFORE INSERT ON public.sn_insumo FOR EACH ROW EXECUTE FUNCTION public.sn_validar_revisao();

CREATE TRIGGER sn_30_fontes BEFORE INSERT ON public.sn_apuracao_local FOR EACH ROW EXECUTE FUNCTION public.sn_validar_fontes();

CREATE TRIGGER sn_30_fontes BEFORE INSERT ON public.sn_parcela FOR EACH ROW EXECUTE FUNCTION public.sn_validar_fontes();

CREATE TRIGGER sn_30_fontes BEFORE INSERT ON public.sn_base_mensal FOR EACH ROW EXECUTE FUNCTION public.sn_validar_fontes();

CREATE TRIGGER sn_30_fontes BEFORE INSERT ON public.sn_documento FOR EACH ROW EXECUTE FUNCTION public.sn_validar_fontes();

CREATE TRIGGER sn_10_arbitrar BEFORE INSERT OR UPDATE ON public.sn_mandato FOR EACH ROW EXECUTE FUNCTION public.sn_arbitrar();

CREATE TRIGGER sn_10_arbitrar BEFORE INSERT OR UPDATE ON public.sn_obrigacao FOR EACH ROW EXECUTE FUNCTION public.sn_arbitrar();

CREATE TRIGGER sn_10_arbitrar BEFORE INSERT OR UPDATE ON public.sn_envio FOR EACH ROW EXECUTE FUNCTION public.sn_arbitrar();

CREATE TRIGGER sn_10_arbitrar BEFORE INSERT OR UPDATE ON public.sn_posicao FOR EACH ROW EXECUTE FUNCTION public.sn_arbitrar();

CREATE TRIGGER sn_10_arbitrar BEFORE INSERT OR UPDATE ON public.sn_declaracao FOR EACH ROW EXECUTE FUNCTION public.sn_arbitrar();

CREATE CONSTRAINT TRIGGER sn_95_conferir_arbitro AFTER INSERT OR UPDATE ON public.sn_obrigacao DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.sn_conferir_arbitro();

CREATE CONSTRAINT TRIGGER sn_95_conferir_arbitro AFTER INSERT OR UPDATE ON public.sn_posicao DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.sn_conferir_arbitro();

CREATE CONSTRAINT TRIGGER sn_95_conferir_arbitro AFTER INSERT OR UPDATE ON public.sn_envio DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.sn_conferir_arbitro();

CREATE CONSTRAINT TRIGGER sn_95_conferir_composicao AFTER INSERT ON public.sn_apuracao_local DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.sn_conferir_composicao();

CREATE CONSTRAINT TRIGGER sn_95_conferir_composicao AFTER INSERT ON public.sn_parcela DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.sn_conferir_composicao();

CREATE CONSTRAINT TRIGGER sn_95_conferir_composicao AFTER INSERT ON public.sn_composicao DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.sn_conferir_composicao();

CREATE CONSTRAINT TRIGGER sn_95_conferir_composicao AFTER INSERT ON public.sn_participante DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.sn_conferir_composicao();

CREATE CONSTRAINT TRIGGER sn_95_conferir_composicao AFTER INSERT ON public.sn_insumo DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.sn_conferir_composicao();

-- Cobertura confirmada explicita valores por estabelecimento; nao inferir ausentes como zero.
-- Contrato JSON: [{vinculo_id: UUID, valor: centavos, hash: SHA256}].
CREATE FUNCTION public.sn_conferir_base() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE total numeric; quantidade bigint; distintos bigint;
BEGIN
 IF NEW.estado <> 'CONFIRMADA' THEN RETURN NULL; END IF;
 IF jsonb_array_length(NEW.cobertura)=0 THEN RAISE EXCEPTION 'SN_COBERTURA_AUSENTE'; END IF;
 IF EXISTS (SELECT 1 FROM jsonb_to_recordset(NEW.cobertura) AS x(vinculo_id uuid,valor bigint,hash text)
  LEFT JOIN public.sn_vinculo v ON v.id=x.vinculo_id AND v.org_id=NEW.org_id AND v.carteira_id=NEW.carteira_id
  WHERE x.valor IS NULL OR x.valor<0 OR x.hash IS NULL OR x.hash !~ '^[0-9a-f]{64}$'
   OR v.id IS NULL OR NOT (daterange(v.inicio,v.fim,'[)') @> NEW.mes::date)
   OR NOT public.sn_acesso_portal(NEW.org_id,v.portal_id,true)) THEN
  RAISE EXCEPTION 'SN_COBERTURA_INVALIDA';
 END IF;
 SELECT sum(x.valor),count(*),count(DISTINCT x.vinculo_id) INTO total,quantidade,distintos
  FROM jsonb_to_recordset(NEW.cobertura) AS x(vinculo_id uuid,valor bigint,hash text);
 IF total IS DISTINCT FROM NEW.valor::numeric OR quantidade<>distintos THEN
  RAISE EXCEPTION 'SN_BASE_DUPLICADA_OU_DIVERGENTE';
 END IF;
 IF EXISTS (SELECT 1 FROM public.sn_vinculo v WHERE v.org_id=NEW.org_id AND v.carteira_id=NEW.carteira_id
   AND v.situacao='ATIVO' AND daterange(v.inicio,v.fim,'[)') @> NEW.mes::date
   AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(NEW.cobertura) AS x(vinculo_id uuid)
     WHERE x.vinculo_id=v.id)) THEN RAISE EXCEPTION 'SN_BASE_INCOMPLETA'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER sn_95_conferir_base AFTER INSERT ON public.sn_base_mensal
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.sn_conferir_base();
REVOKE ALL ON FUNCTION public.sn_conferir_base() FROM PUBLIC;

CREATE FUNCTION public.sn_impedir_truncate() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN RAISE EXCEPTION 'SN_HISTORICO_IMUTAVEL'; END $$;
REVOKE ALL ON FUNCTION public.sn_impedir_truncate() FROM PUBLIC;
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['sn_organizacao','sn_membro','sn_carteira','sn_vinculo',
  'sn_apuracao_local','sn_parcela','sn_base_mensal','sn_composicao','sn_participante',
  'sn_insumo','sn_mandato','sn_obrigacao','sn_envio','sn_posicao','sn_declaracao','sn_documento','sn_evento']
 LOOP
  EXECUTE format('CREATE TRIGGER sn_00_nao_truncar BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.sn_impedir_truncate()',t);
 END LOOP;
END $$;

-- Indices de referencias opcionais/revisoes, sem alterar indices/contratos legados.
CREATE INDEX sn_local_anterior_idx ON public.sn_apuracao_local(org_id,carteira_id,anterior_id);
CREATE INDEX sn_local_snapshot_idx ON public.sn_apuracao_local(snapshot_id);
CREATE INDEX sn_base_anterior_idx ON public.sn_base_mensal(org_id,carteira_id,anterior_id);
CREATE INDEX sn_base_fs12_idx ON public.sn_base_mensal(fs12_id);
CREATE INDEX sn_composicao_anterior_idx ON public.sn_composicao(org_id,carteira_id,anterior_id);
CREATE INDEX sn_composicao_matriz_idx ON public.sn_composicao(org_id,carteira_id,matriz_id);
CREATE INDEX sn_participante_local_idx ON public.sn_participante(org_id,carteira_id,local_id);
CREATE INDEX sn_envio_fs12_idx ON public.sn_envio(comando_fs12_id);
CREATE INDEX sn_declaracao_matriz_idx ON public.sn_declaracao(org_id,carteira_id,matriz_id);
CREATE INDEX sn_declaracao_antecessora_idx ON public.sn_declaracao(antecessora_posicao_id,obrigacao_id);
CREATE INDEX sn_documento_anterior_idx ON public.sn_documento(org_id,carteira_id,anterior_id);

-- Nao expor funcoes SECURITY DEFINER como portas genericas.
REVOKE ALL ON FUNCTION public.sn_guardar_linha() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sn_validar_identidade() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sn_validar_revisao() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sn_validar_fontes() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sn_arbitrar() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sn_conferir_arbitro() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sn_conferir_composicao() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sn_auditar() FROM PUBLIC;
-- Predicados so retornam autorizacao do usuario/org correntes, nunca identidades alheias.
-- Sem GRANT de tabelas: ativacao exige portas especificas revisadas e grants delimitados.
-- Sem triggers no legado: impedir mudanca de identidade/escritor legado no corte requer
-- integracao propria. Hash/prova declarados nao substituem verificacao de bytes no storage.
-- A derivacao HMAC do token, prova de outorga, janela fiscal, cobertura por estabelecimento,
-- recebimento oficial e conciliacao admissivel sao deveres das portas de dominio futuras.
-- Esta estrutura nao certifica essas provas nem habilita transporte pela existencia de linha.
COMMIT;
