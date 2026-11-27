# Farol de valores

O farol de valores estima a tarifa bruta por quilômetro de uma oferta de
corrida. Quando a tela identificada como `ride-offer` contém os dados
necessários, o painel do Copiloto exibe um cartão colorido com valor da corrida,
distância total, tempo total, tarifa por quilômetro e classificação, além do
valor sugerido com base na tarifa configurada. O cartão aparece sobre os apps
monitorados e permanece visível enquanto a oferta continuar sendo detectada,
salvo quando o motorista o fecha tocando no cartão.
O semáforo à esquerda acende a luz correspondente à classificação, e a distância
total recebe destaque visual; ícones ajudam a identificar valor, tempo e tarifa.
Quando os custos do veículo estão configurados, o cartão também mostra os gastos
estimados de gasolina e óleo e o valor líquido da corrida.

## Fluxo de implementação

1. `AccessibilityScreenService` observa eventos de acessibilidade dos pacotes
   permitidos em `TargetAppPackages.kt`. Após 800 ms sem novos eventos
   relevantes, coleta a árvore de acessibilidade e, no Android 11 ou superior,
   captura a tela para OCR com Google ML Kit.
2. `screenModel.ts` combina os resultados de acessibilidade e OCR e identifica
   textos duplicados por sobreposição das áreas. `screenRegistry.ts` reconhece
   a oferta quando encontra categoria (`Moto` ou `Carro`), valor da corrida,
   trecho de embarque e trecho até o destino.
3. `App.tsx` passa os campos extraídos, a tarifa desejada e, quando preenchidos,
   os custos do veículo para `calculateFareSignal` em
   `src/screen/fareSignal.ts`. Quando o resultado é válido, o app atualiza o
   cartão sobreposto pelo módulo nativo; quando a observação deixa de ser uma
   oferta calculável, solicita a remoção. As configurações do Assistente e os
   custos são salvos localmente com AsyncStorage. Na seção **Assistente**, o
   motorista pode desligar o farol de valores ou a coleta automática de
   pagamentos e ver uma prévia ilustrativa do cartão.
4. `ScreenMonitorModule.kt` encaminha a chamada para
   `AccessibilityScreenService.kt`, que desenha uma janela
   `TYPE_ACCESSIBILITY_OVERLAY` não focalizável. O cartão pode ser fechado com
   um toque; a janela não tem temporizador e permanece enquanto a oferta for
   detectada e o farol estiver ligado. É removida quando a tela muda, o
   monitoramento é pausado, outro app passa ao primeiro plano ou o serviço é
   interrompido.

## Cálculo e classificação

Valores monetários seguem o formato brasileiro. Distâncias devem ser
reconhecidas com unidade `m` ou `km`; metros são convertidos para quilômetros.

```text
distância total (km) = distância até embarque + distância até destino
tempo total (min)    = tempo até embarque + tempo até destino
tarifa (R$/km)       = valor da corrida (R$) / distância total (km)
valor sugerido (R$)  = distância total (km) * tarifa desejada (R$/km)
```

Com os quatro dados de custos preenchidos:

```text
gasto com gasolina (R$) = distância total (km) / rendimento (km/L) * preço (R$/L)
gasto com óleo (R$)     = distância total (km) / intervalo de troca (km) * preço por troca (R$)
valor líquido (R$)      = valor da corrida - gasto com gasolina - gasto com óleo
tarifa líquida (R$/km)  = valor líquido / distância total
```

O odômetro usa as mesmas fórmulas e atualiza os valores durante o percurso. A
classificação do farol usa a tarifa líquida quando os quatro custos são válidos;
sem eles, mantém a classificação bruta e sinaliza que a configuração está
pendente. A classificação usa o resultado sem arredondar:

| Tarifa calculada | Classificação | Fundo |
| --- | --- | --- |
| menor que R$ 1,30/km | Ruim | Vermelho (`#C62828`) |
| de R$ 1,30/km até menos de R$ 1,50/km | Média | Amarelo (`#F9A825`) |
| R$ 1,50/km ou mais | Boa | Verde (`#2E7D32`) |

Valores e totais são formatados com duas casas decimais. O tempo total é exibido
em minutos inteiros. O valor sugerido continua sendo calculado pela tarifa
desejada e distância total; o valor líquido desconta apenas gasolina e óleo.
Manutenção adicional, pedágios, tempo parado, comissão, impostos e
deslocamentos após o destino não são considerados.

## Constantes e pontos ajustáveis

| Ajuste | Local | Valor atual | Efeito |
| --- | --- | --- | --- |
| Debounce da análise | `AccessibilityScreenService.kt`, `SCREEN_SETTLE_DELAY_MILLIS` | `800L` | Espera após eventos da tela antes de coletar textos e executar OCR. Aumentar pode evitar leitura de telas ainda renderizando, mas atrasa o farol. |
| Limite de nós de acessibilidade | `AccessibilityScreenService.kt`, `maxNodes` | `500` | Limita a quantidade de nós visitados por análise. |
| Limites de classificação | `src/screen/fareSignal.ts`, classificação em `calculateFareSignal` | `1.3` e `1.5` R$/km | Altera as fronteiras entre ruim, média e boa. Atualize também os testes em `fareSignal.test.ts`. |
| Tarifa desejada pelo motorista | App: seção **Tarifa por quilômetro**; persistência em `ScreenMonitorModule.kt` | `1,50` R$/km | Determina o valor sugerido (`distância total * tarifa desejada`). Aceita valores maiores que zero até R$ 1.000,00/km; fica salva nas preferências privadas do Android. |
| Custos do veículo | App: seção **Custos do veículo**; AsyncStorage | Sem valores iniciais | Rendimento (km/L), preço por litro, intervalo de troca (km) e preço por troca determinam os descontos de gasolina e óleo; são salvos localmente no dispositivo. |
| Assistente | App: seção **Assistente**; AsyncStorage | Farol e coleta automática ligados | Permite desligar a sobreposição do farol e a abertura automática da coleta de pagamento. A inclusão manual de pagamentos continua disponível. |
| Duração do farol | Observações do app e serviço de acessibilidade | Enquanto a oferta for detectada | O cartão é atualizado enquanto houver oferta calculável e ocultado quando ela deixa de ser identificada ou sai do primeiro plano. |
| Cores | `src/screen/fareSignal.ts`, `backgroundColor` | vermelho `#C62828`, amarelo `#F9A825`, verde `#2E7D32` | Cor retornada pelo cálculo e aplicada ao cartão sobreposto. |
| Formatos de extração | `src/screen/screenRegistry.ts`, definição `ride-offer` | moeda `R$`, tempo `min`, distância `m`/`km` | Determina quais textos formam uma oferta e quais dois trechos são usados. |
| Apps monitorados | `TargetAppPackages.kt` | lista de pacotes configurada no código | Pacotes fora da lista não são analisados. |

## Gargalos e limitações

- **Debounce e OCR:** a análise espera o debounce e a captura/OCR do ML Kit
  antes de emitir a observação. Uma oferta pode desaparecer antes de terminar
  o processamento; aumentar o limite de nós ou a frequência de eventos também
  pode elevar o custo de CPU, memória e bateria.
- **Dependência do formato visual:** a extração usa expressões regulares para
  moeda e textos como `7 min (867 m)`. Mudanças de layout, idioma, abreviação,
  pontuação ou texto exibido no app de corrida podem impedir a identificação.
- **Unidade obrigatória no cálculo:** embora a expressão da oferta aceite
  distância sem unidade para identificar a tela, o cálculo exige `m` ou `km`.
  Se OCR/a árvore omitirem a unidade, não haverá farol calculável.
- **Ordem dos dois trechos:** embarque e destino são escolhidos pela ordem em
  que os elementos são retornados (OCR primeiro, depois acessibilidade), e não
  pela posição vertical. Se o app reordenar os elementos ou o OCR encontrar
  outros textos parecidos, os dois trechos podem ser associados incorretamente.
- **Erro de OCR/acessibilidade:** algarismos ou vírgulas confundidos mudam
  valor, distância e classe; por exemplo, interpretar metros como quilômetros
  altera bastante o resultado. Valores ausentes, inválidos, não positivos ou
  distância total zero são rejeitados em vez de gerar classificação.
- **Estimativa simplificada:** a tarifa líquida por quilômetro não representa
  lucro nem remuneração por hora. O tempo é apenas mostrado; não participa da
  classe. Os custos dependem dos valores informados pelo motorista e não incluem
  trânsito, espera, retorno vazio, bônus, tarifas dinâmicas ou outros gastos.
- **Tarifa desejada:** o valor sugerido depende da tarifa informada pelo
  motorista; ela não é inferida do app nem validada contra custos reais. Uma
  configuração muito baixa ou alta produz um valor sugerido igualmente
  inadequado. O limite de entrada de R$ 1.000,00/km apenas evita valores
  absurdos por erro de digitação.
- **Exibição:** o cartão depende do serviço de acessibilidade estar conectado
  e da oferta continuar no primeiro plano. Abra o Copiloto para conferir a
  captura e a classificação quando o cartão não puder ser calculado.
- **Plataforma:** a captura e o cálculo dependem do serviço de acessibilidade
  habilitado e do Android. O farol não está disponível no iOS.

## Testes

`src/screen/fareSignal.test.ts` valida a soma de distância e tempo, o desconto
proporcional de gasolina e óleo, a classificação líquida, os três limiares da
tarifa, a conversão de metros e valores monetários e a rejeição de distâncias
sem unidade. Mudanças nas expressões de extração devem manter também os testes
de `src/screen/screenRegistry.test.ts`.
