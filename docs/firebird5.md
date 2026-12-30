# Firebird 5 no TronSoftOS (branch dev)

- Servidor novo recebe o Firebird 5.0.4. Para instalar o 2.5: `TRONSOFTOS_FIREBIRD_MAJOR=2.5`.
- Servidor que ja tem Firebird mantem a versao. Atualizar o TronSoftOS nunca troca o Firebird.
- A troca de 2.5 para 5 e feita so por `scripts/migrate-firebird25-to-5.sh`.
- Um servidor com Firebird 5 deve continuar na branch `dev`: a `main` ainda copia o template do 2.5.

## Migrar um servidor 2.5

1. `sudo bash scripts/migrate-firebird25-to-5.sh --check`: ensaio em copias, com o servidor em uso. Mostra o tempo de cada banco.
2. Com a casa fechada: `sudo bash scripts/migrate-firebird25-to-5.sh --apply`. Compara o numero de registros de todas as tabelas e volta sozinho ao 2.5 se algo falhar.
3. `sudo bash scripts/migrate-firebird25-to-5.sh --rollback`: volta ao 2.5 com os bancos guardados. O que foi lancado depois da migracao fica somente em `pre-firebird5/<data>/fb5-data`.

Os bancos 2.5 ficam em `/opt/tronfire-storage/firebird/pre-firebird5/<data>/old`; o script nunca os apaga.

## Limites

- HA: o script recusa; principal e reserva precisam ser migrados juntos.
- O agendamento `firebird-nightly`, instalado a parte em alguns clientes, e desligado na migracao: ele conhece so o `fb_smp_server`.
- Usuarios do Firebird alem do SYSDBA precisam ser recriados (o script avisa).

## Compatibilidade com programas 2.5

O `firebird.conf` usa `Legacy_Auth`, `WireCrypt = Enabled` e `DataTypeCompatibility = 2.5`. Sem o ultimo, o cliente 2.5 falha com
`Incorrect values within SQLDA structure` em `CURRENT_TIMESTAMP` e em `SUM` de `NUMERIC(18,x)`/`BIGINT`.
As funcoes `ib_udf`/`fbudf` sao trocadas pelo script oficial `udf_replace.sql`.
