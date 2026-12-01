# MySound

Player pessoal de áudio. A busca inicial mostra até 12 opções para a música/artista digitados. Em cada resultado, use **Mais músicas deste artista** para carregar até 100 resultados do artista/canal selecionado; resultados cujo título/canal não mencione o nome escolhido são filtrados. Ao iniciar uma faixa dessa lista, os controles Próxima/Anterior e o fim da faixa percorrem a fila.

## Executar

1. Instale Python 3.10 ou mais recente.
2. Instale as dependências com `pip install -r requirements.txt`.
3. Inicie na pasta do projeto com `uvicorn main:app --host 0.0.0.0 --port 8000`.
4. Abra `http://localhost:8000` e crie o acesso inicial na tela.

O arquivo `allowed_users.json` foi iniciado vazio para que nenhum dado de acesso pessoal seja incluído no pacote. A configuração original não correspondia ao formato de senha protegida esperado pelo servidor; será necessário criar novamente o acesso inicial na tela.
