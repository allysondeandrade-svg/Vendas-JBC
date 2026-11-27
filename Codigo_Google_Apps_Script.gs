/**
 * ============================================================================
 * VENDAS JBC - BACKEND GOOGLE APPS SCRIPT
 * ============================================================================
 * Sincronização 24h de Vendas e Catálogo de Produtos.
 * Abas utilizadas na Planilha:
 * - "V" (antiga Vendas): [Data/Hora, Vendedor, SKU, Produto, Preço (R$), Cliente, Contato, Endereço, Frete, Pagamento, Observação, Comissão (R$), Lucro (R$), ID Venda]
 * - "P" (ou "Produtos"): [SKU, Nome do Produto, Preço Venda (R$), Custo (R$)]
 */

const SHEET_NAMES = {
  SALES: "V",      // Nome da aba de vendas
  PRODUCTS: "P"    // Nome da aba de produtos (suporta "P" ou "Produtos")
};

function doGet(e) {
  try {
    var action = (e && e.parameter && e.parameter.action) ? e.parameter.action : "getAll";
    if (action === "ping") {
      return createJsonResponse({ status: "success", message: "Conexão ativa 24h com Vendas JBC!" });
    }
    var prods = readProductsFromSheet();
    var sales = readSalesFromSheet();
    return createJsonResponse({ status: "success", products: prods, sales: sales });
  } catch (err) {
    return createJsonResponse({ status: "error", message: err.toString() });
  }
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return createJsonResponse({ status: "error", message: "Dados não enviados" });
    }
    var payload = JSON.parse(e.postData.contents);
    var action = payload.action;

    if (action === "ping") {
      return createJsonResponse({ status: "success", message: "Conexão com Google Sheets ativa!" });
    }

    if (action === "addSale" || action === "addSalesBatch") {
      var lock = LockService.getScriptLock();
      try {
        lock.waitLock(15000); // Aguarda até 15s para evitar colisão entre gravações simultâneas
      } catch (lockErr) {
        console.warn("Lock não adquirido imediatamente:", lockErr);
      }

      var sheet = getSalesSheet();
      var colMap = getSalesColumnMap(sheet);
      var catalogProds = readProductsFromSheet();

      function resolveSkuAndProduct(skuIn, prodIn) {
        var s = String(skuIn || "").trim();
        var p = String(prodIn || "").trim();

        if (!s && p.indexOf(" - ") !== -1) {
          var parts = p.split(" - ");
          s = parts[0].trim();
          p = parts.slice(1).join(" - ").trim();
        }

        if (catalogProds && catalogProds.length > 0) {
          var pLower = p.toLowerCase();
          var sLower = s.toLowerCase();

          if (s && (!p || pLower === "não informado" || pLower === "nao informado")) {
            var mBySku = catalogProds.find(function(item) {
              return String(item.sku || "").trim().toLowerCase() === sLower;
            });
            if (mBySku) {
              p = mBySku.name || mBySku.product || p;
            }
          }

          if (p && (!s || sLower === "não informado" || sLower === "nao informado")) {
            var mByName = catalogProds.find(function(item) {
              var catName = String(item.name || item.product || "").trim().toLowerCase();
              return catName === pLower;
            });
            if (mByName) {
              s = mByName.sku || s;
            }
          }

          if (s && !p) {
            var mNameMatch = catalogProds.find(function(item) {
              return String(item.name || item.product || "").trim().toLowerCase() === sLower;
            });
            if (mNameMatch) {
              p = mNameMatch.name || mNameMatch.product;
              s = mNameMatch.sku || "";
            }
          }
        }

        return { sku: s, produto: p };
      }

      function formatFilialCode(val) {
        var str = String(val || "").toUpperCase().trim();
        if (str.indexOf("ITQ") !== -1 || str.indexOf("ITAQ") !== -1) return "ITQ";
        if (str.indexOf("GRU") !== -1 || str.indexOf("GUAR") !== -1) return "GRU";
        return str ? str.substring(0, 3) : "GRU";
      }

      // Se for uma lista de vendas (lote enviado pelo frontend para múltiplos produtos)
      var salesList = [];
      if (action === "addSalesBatch" && Array.isArray(payload.sales)) {
        salesList = payload.sales;
      } else {
        var singleOrGroup = payload.sale || payload;
        // Se veio um objeto de venda com múltiplos itens
        if (singleOrGroup.itens && Array.isArray(singleOrGroup.itens) && singleOrGroup.itens.length > 1) {
          var count = singleOrGroup.itens.length;
          for (var idx = 0; idx < count; idx++) {
            var itm = singleOrGroup.itens[idx];
            var itmQtd = itm.quantidade || itm.qtd || 1;
            var itmPrecoNum = (typeof itm.preco === "number") ? itm.preco : (parseFloat(String(itm.preco || "0").replace(/\./g, "").replace(",", ".")) || 0);
            var itmSubtotalNum = itmPrecoNum * itmQtd;

            var itmPrecoStr = itmPrecoNum.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            var itmSubtotalStr = itmSubtotalNum.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

            var itmComissao = "0,00";
            var itmLucro = "0,00";
            if (typeof itm.basePrice === "number" && typeof itm.preco === "number") {
              itmComissao = ((itm.preco - itm.basePrice) * itmQtd).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            }
            if (typeof itm.basePrice === "number" && typeof itm.cost === "number") {
              itmLucro = ((itm.basePrice - itm.cost) * itmQtd).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            }

            salesList.push({
              dateString: singleOrGroup.dateString,
              vendedor: singleOrGroup.vendedor,
              filial: singleOrGroup.filial,
              qtd: itmQtd,
              sku: itm.sku,
              produto: itm.produto,
              precoUnitario: itmPrecoStr,
              precoTotal: itmSubtotalStr,
              preco: itmPrecoStr,
              cliente: singleOrGroup.cliente,
              contato: singleOrGroup.contato,
              endereco: singleOrGroup.endereco,
              frete: (idx === 0) ? (singleOrGroup.frete || "") : "Incluso",
              pagamento: singleOrGroup.pagamento,
              observacao: `Item ${idx + 1}/${count}${singleOrGroup.observacao && singleOrGroup.observacao !== 'Nenhuma' ? ' - ' + singleOrGroup.observacao : ''}`,
              comissao: itmComissao !== "0,00" ? itmComissao : (singleOrGroup.comissao || "0,00"),
              lucro: itmLucro !== "0,00" ? itmLucro : (singleOrGroup.lucro || "0,00"),
              id: (singleOrGroup.id || ("sale-" + new Date().getTime())) + "-" + (idx + 1)
            });
          }
        } else {
          salesList.push(singleOrGroup);
        }
      }

      // Processa cada venda e insere na aba V
      // Para manter a ordem correta das linhas inseridas no topo, insere na ordem reversa
      for (var sIdx = salesList.length - 1; sIdx >= 0; sIdx--) {
        var sItem = salesList[sIdx];
        var sDataHora = sItem.dateString || Utilities.formatDate(new Date(), Session.getScriptTimeZone() || "America/Sao_Paulo", "dd/MM/yyyy HH:mm");

        var sPreco = sItem.precoUnitario || sItem.preco;
        var sSku = sItem.sku;
        var sProd = sItem.produto;
        var sQtd = sItem.qtd || 1;
        var sPrecoTotal = sItem.precoTotal || sItem.total;

        if (sItem.itens && sItem.itens.length === 1) {
          var subItm = sItem.itens[0];
          if (subItm.preco !== undefined) {
            sPreco = typeof subItm.preco === "number" 
              ? subItm.preco.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
              : subItm.preco;
          }
          if (subItm.quantidade || subItm.qtd) sQtd = subItm.quantidade || subItm.qtd;
          if (subItm.subtotal !== undefined) {
            sPrecoTotal = typeof subItm.subtotal === "number"
              ? subItm.subtotal.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
              : subItm.subtotal;
          }
          if (!sSku) sSku = subItm.sku || "";
          if (!sProd) sProd = subItm.produto || "";
        }

        var res = resolveSkuAndProduct(sSku, sProd);

        var rowObj = {
          dateString: sDataHora,
          vendedor: sItem.vendedor || "",
          filial: formatFilialCode(sItem.filial || sItem.unidade),
          qtd: sQtd,
          sku: res.sku,
          precoUnitario: sPreco || "0,00",
          precoTotal: sPrecoTotal || sPreco || "0,00",
          preco: sPreco || "0,00",
          produto: res.produto,
          cliente: sItem.cliente || "",
          contato: sItem.contato || "",
          endereco: sItem.endereco || "",
          frete: sItem.frete || "",
          pagamento: sItem.pagamento || "",
          observacao: sItem.observacao || "",
          comissao: sItem.comissao || "0,00",
          lucro: sItem.lucro || "0,00",
          id: sItem.id || ("sale-" + new Date().getTime())
        };

        insertSaleRowByMap(sheet, colMap, rowObj);
      }

      try {
        lock.releaseLock();
      } catch (e) {}

      return createJsonResponse({ status: "success", message: salesList.length + " produto(s) gravado(s) com sucesso na aba V!" });
    }

    if (action === "editSale") {
      var editData = payload.sale || payload;
      var editSheet = getSalesSheet();
      var dataValues = editSheet.getDataRange().getValues();
      var colMap = getSalesColumnMap(editSheet);
      var idIndex = colMap.id !== -1 ? colMap.id : (editSheet.getLastColumn() - 1);

      for (var i = 1; i < dataValues.length; i++) {
        var rowId = String(dataValues[i][idIndex] || dataValues[i][12] || dataValues[i][13] || "");
        if (rowId === String(editData.id)) {
          var rowNum = i + 1;
          updateSaleRowByMap(editSheet, colMap, rowNum, editData, dataValues[i]);
          return createJsonResponse({ status: "success", message: "Venda editada!" });
        }
      }
      return createJsonResponse({ status: "error", message: "Venda não encontrada" });
    }

    if (action === "deleteSale") {
      var delId = String(payload.id || (payload.data && payload.data.id) || "").trim();
      var delProd = String(payload.produto || (payload.data && payload.data.produto) || "").toLowerCase().trim();
      var delVend = String(payload.vendedor || (payload.data && payload.data.vendedor) || "").toLowerCase().trim();
      var delPreco = String(payload.preco || (payload.data && payload.data.preco) || "").replace("R$", "").replace(/\s/g, "").trim();
      var delData = String(payload.dateString || (payload.data && payload.data.dateString) || "").trim();

      var delSheet = getSalesSheet();
      var dValues = delSheet.getDataRange().getValues();
      if (dValues.length <= 1) {
        return createJsonResponse({ status: "success", message: "Planilha vazia." });
      }

      var lastColIdx = delSheet.getLastColumn() - 1;
      var deleted = false;

      // 1ª Tentativa: busca reversa por ID exato em qualquer uma das possíveis colunas de ID
      var colMap = getSalesColumnMap(delSheet);
      if (delId) {
        for (var d = dValues.length - 1; d >= 1; d--) {
          var row = dValues[d];
          var curId = String((colMap.id !== -1 ? row[colMap.id] : "") || row[lastColIdx] || row[13] || row[12] || "").trim();
          if (curId === delId) {
            delSheet.deleteRow(d + 1);
            deleted = true;
            break;
          }
        }
      }

      // 2ª Tentativa: se não encontrou por ID (ex: linhas importadas antigas sem ID salvo),
      // faz match pelos dados da venda mapeados dinamicamente: Data/Hora + Vendedor + Produto
      if (!deleted && (delProd || delVend || delData)) {
        for (var d2 = dValues.length - 1; d2 >= 1; d2--) {
          var r = dValues[d2];
          var rawDate = colMap.data !== -1 ? r[colMap.data] : r[0];
          var rDateStr = "";
          if (Object.prototype.toString.call(rawDate) === "[object Date]" || rawDate instanceof Date) {
            rDateStr = Utilities.formatDate(rawDate, Session.getScriptTimeZone() || "America/Sao_Paulo", "dd/MM/yyyy HH:mm");
          } else {
            rDateStr = String(rawDate || "").trim();
          }

          var rVend = colMap.vendedor !== -1 ? String(r[colMap.vendedor] || "").toLowerCase().trim() : "";
          var rSku = colMap.sku !== -1 ? String(r[colMap.sku] || "").toLowerCase().trim() : "";
          var rProd = colMap.produto !== -1 ? String(r[colMap.produto] || "").toLowerCase().trim() : "";
          var rPreco = colMap.preco !== -1 ? String(r[colMap.preco] || "").replace("R$", "").replace(/\s/g, "").trim() : "";

          var matchVend = !delVend || rVend === delVend;
          var matchProd = !delProd || rProd === delProd || rSku === delProd || rProd.indexOf(delProd) !== -1;
          var matchPreco = !delPreco || rPreco === delPreco;

          var matchData = true;
          if (delData && rDateStr) {
            var shortDelData = delData.substring(0, 10);
            var shortRDate = rDateStr.substring(0, 10);
            matchData = (delData === rDateStr) || (shortDelData === shortRDate);
          }

          if (matchVend && matchProd && matchData && matchPreco) {
            delSheet.deleteRow(d2 + 1);
            deleted = true;
            break;
          }
        }
      }

      if (deleted) {
        return createJsonResponse({ status: "success", message: "Venda excluída da aba V!" });
      }
      return createJsonResponse({ status: "success", message: "Venda removida (ou já não constava na planilha)." });
    }

    // Upsert individual de Produto
    if (action === "saveProduct") {
      var pData = payload.data || payload.product || payload;
      upsertSingleProduct(pData);
      return createJsonResponse({ status: "success", message: "Produto salvo com sucesso!" });
    }

    // Salvar Lote de Produtos
    if (action === "saveProducts") {
      var prodList = payload.products || [];
      var pSheet = getProductsSheet();
      var lRow = pSheet.getLastRow();
      if (lRow > 1) {
        pSheet.getRange(2, 1, lRow - 1, Math.max(pSheet.getLastColumn(), 4)).clearContent();
      }
      if (prodList.length > 0) {
        var pRows = prodList.map(function(p, idx) {
          return [
            p.sku || ("SKU-" + (idx + 1)),
            p.name || p.product || "",
            p.price || "0,00",
            p.cost || ""
          ];
        });
        pSheet.getRange(2, 1, pRows.length, 4).setValues(pRows);
      }
      return createJsonResponse({ status: "success", message: prodList.length + " produtos salvos na aba P!" });
    }

    // Excluir Produto
    if (action === "deleteProduct") {
      var prodInfo = payload.data || payload;
      deleteProductFromSheet(prodInfo);
      return createJsonResponse({ status: "success", message: "Produto excluído!" });
    }

    return createJsonResponse({ status: "error", message: "Ação não reconhecida: " + action });
  } catch (err) {
    return createJsonResponse({ status: "error", message: err.toString() });
  }
}

// Helper robusto para mapear cada coluna da aba "V" pelos cabeçalhos reais da linha 1
function getSalesColumnMap(sheet) {
  // Antes de mapear, corrige automaticamente anomalias de colunas duplicadas ou fora de ordem
  cleanUpSalesHeaders(sheet);

  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var headerValues = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var headers = headerValues.map(function(h) { return String(h || "").toLowerCase().trim(); });

  function findExactOrIncludes(matches, excludeIdxs) {
    // 1ª passada: match exato
    for (var m = 0; m < matches.length; m++) {
      var target = matches[m].toLowerCase();
      var idx = headers.findIndex(function(h, colIdx) {
        if (excludeIdxs && excludeIdxs.indexOf(colIdx) !== -1) return false;
        return h === target;
      });
      if (idx !== -1) return idx;
    }
    // 2ª passada: substring match
    for (var m2 = 0; m2 < matches.length; m2++) {
      var target2 = matches[m2].toLowerCase();
      var idx2 = headers.findIndex(function(h, colIdx) {
        if (excludeIdxs && excludeIdxs.indexOf(colIdx) !== -1) return false;
        return h.indexOf(target2) !== -1;
      });
      if (idx2 !== -1) return idx2;
    }
    return -1;
  }

  var used = [];

  // Data/Hora (primeira coluna contendo "data")
  var idxData = findExactOrIncludes(["data/hora", "data", "data e hora"], used);
  if (idxData === -1) idxData = 0;
  used.push(idxData);

  // Vendedor
  var idxVendedor = findExactOrIncludes(["vendedor", "vend"], used);
  if (idxVendedor !== -1) used.push(idxVendedor);

  // Local (Unidade / Filial)
  var idxFilial = findExactOrIncludes(["local", "localização", "localizacao", "unidade", "filial", "loja", "unid", "polo"], used);
  if (idxFilial !== -1) used.push(idxFilial);

  // Qtd (Quantidade)
  var idxQtd = findExactOrIncludes(["qtd", "quantidade", "quant"], used);
  if (idxQtd !== -1) used.push(idxQtd);

  // SKU
  var idxSku = findExactOrIncludes(["sku", "código", "codigo"], used);
  if (idxSku !== -1) used.push(idxSku);

  // Preço Unitário
  var idxPrecoUnitario = findExactOrIncludes(["preço unitário (r$)", "preço unitário", "preco unitario", "unitário", "unitario", "preço unid", "preco unid"], used);
  if (idxPrecoUnitario !== -1) used.push(idxPrecoUnitario);

  // Preço Total
  var idxPrecoTotal = findExactOrIncludes(["preço total (r$)", "preço total", "preco total", "total (r$)", "valor total", "preço total"], used);
  if (idxPrecoTotal !== -1) used.push(idxPrecoTotal);

  // Preço genérico (caso a planilha use apenas uma coluna de Preço)
  var idxPreco = findExactOrIncludes(["preço (r$)", "preco (r$)", "preço", "preco", "valor"], used);
  if (idxPreco === -1) {
    idxPreco = idxPrecoUnitario !== -1 ? idxPrecoUnitario : idxPrecoTotal;
  } else {
    used.push(idxPreco);
  }

  // ID Venda
  var idxId = findExactOrIncludes(["id venda", "id_venda", "idvenda", "id"], used);
  if (idxId !== -1) used.push(idxId);

  // Produto
  var idxProduto = findExactOrIncludes(["produto", "nome do produto", "prod", "item", "descrição", "descricao"], used);
  if (idxProduto !== -1) used.push(idxProduto);

  // Outros campos secundários
  var idxCliente = findExactOrIncludes(["cliente", "comprador", "nome cliente"], used);
  if (idxCliente !== -1) used.push(idxCliente);

  var idxContato = findExactOrIncludes(["contato", "telefone", "tel", "celular", "whats"], used);
  if (idxContato !== -1) used.push(idxContato);

  var idxEndereco = findExactOrIncludes(["endereço", "endereco", "endereço entrega"], used);
  if (idxEndereco !== -1) used.push(idxEndereco);

  var idxFrete = findExactOrIncludes(["frete"], used);
  if (idxFrete !== -1) used.push(idxFrete);

  var idxPagamento = findExactOrIncludes(["pagamento", "pagto", "forma"], used);
  if (idxPagamento !== -1) used.push(idxPagamento);

  var idxObservacao = findExactOrIncludes(["observação", "observacao", "obs"], used);
  if (idxObservacao !== -1) used.push(idxObservacao);

  var idxComissao = findExactOrIncludes(["comissão (r$)", "comissão", "comissao"], used);
  if (idxComissao !== -1) used.push(idxComissao);

  var idxLucro = findExactOrIncludes(["lucro (r$)", "lucro"], used);
  if (idxLucro !== -1) used.push(idxLucro);

  if (idxId === -1) {
    idxId = headers.length - 1;
  }

  return {
    headersCount: headers.length,
    data: idxData,
    vendedor: idxVendedor,
    filial: idxFilial,
    qtd: idxQtd,
    sku: idxSku,
    precoUnitario: idxPrecoUnitario,
    precoTotal: idxPrecoTotal,
    preco: idxPreco,
    produto: idxProduto,
    cliente: idxCliente,
    contato: idxContato,
    endereco: idxEndereco,
    frete: idxFrete,
    pagamento: idxPagamento,
    observacao: idxObservacao,
    comissao: idxComissao,
    lucro: idxLucro,
    id: idxId
  };
}

// Corrige e normaliza os cabeçalhos da linha 1 da aba V para evitar colunas duplicadas
function cleanUpSalesHeaders(sheet) {
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var range = sheet.getRange(1, 1, 1, lastCol);
  var rawHeaders = range.getValues()[0];
  var modified = false;

  // Se a coluna B estiver duplicada como "Data/Hora", remove a duplicata imediatamente
  var firstH = String(rawHeaders[0] || "").trim().toLowerCase();
  var secondH = String(rawHeaders[1] || "").trim().toLowerCase();
  if (firstH.indexOf("data") !== -1 && secondH.indexOf("data") !== -1) {
    sheet.deleteColumn(2);
    modified = true;
    lastCol = Math.max(sheet.getLastColumn(), 1);
    rawHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  }

  // Verifica se a coluna Local existe. Se não existir, insere após Vendedor
  var headersLower = rawHeaders.map(function(h) { return String(h || "").trim().toLowerCase(); });
  var hasLocal = headersLower.some(function(h) {
    return h === "local" || h.indexOf("local") !== -1 || h === "unidade" || h.indexOf("unidade") !== -1 || h === "filial" || h.indexOf("filial") !== -1;
  });

  if (!hasLocal) {
    var vIdx = headersLower.findIndex(function(h) { return h.indexOf("vendedor") !== -1; });
    var afterCol = (vIdx !== -1) ? (vIdx + 1) : 2;
    sheet.insertColumnAfter(afterCol);
    sheet.getRange(1, afterCol + 1).setValue("Local");
    sheet.getRange(1, afterCol + 1).setFontWeight("bold").setBackground("#5925dc").setFontColor("#ffffff");
    modified = true;
  }
}

function buildSaleRowArray(colMap, saleData) {
  var row = new Array(colMap.headersCount);
  for (var k = 0; k < colMap.headersCount; k++) row[k] = "";

  if (colMap.data !== -1) row[colMap.data] = saleData.dateString || "";
  if (colMap.vendedor !== -1) row[colMap.vendedor] = saleData.vendedor || "";
  if (colMap.filial !== -1) row[colMap.filial] = saleData.filial || "GRU";
  if (colMap.qtd !== -1) row[colMap.qtd] = saleData.qtd !== undefined ? saleData.qtd : 1;
  if (colMap.sku !== -1) row[colMap.sku] = saleData.sku || "";
  if (colMap.precoUnitario !== -1) row[colMap.precoUnitario] = saleData.precoUnitario || saleData.preco || "0,00";
  if (colMap.precoTotal !== -1) row[colMap.precoTotal] = saleData.precoTotal || saleData.total || saleData.preco || "0,00";
  if (colMap.preco !== -1 && colMap.preco !== colMap.precoUnitario && colMap.preco !== colMap.precoTotal) {
    row[colMap.preco] = saleData.preco || "0,00";
  }
  if (colMap.produto !== -1) row[colMap.produto] = saleData.produto || "";
  if (colMap.cliente !== -1) row[colMap.cliente] = saleData.cliente || "";
  if (colMap.contato !== -1) row[colMap.contato] = saleData.contato || "";
  if (colMap.endereco !== -1) row[colMap.endereco] = saleData.endereco || "";
  if (colMap.frete !== -1) row[colMap.frete] = saleData.frete || "";
  if (colMap.pagamento !== -1) row[colMap.pagamento] = saleData.pagamento || "";
  if (colMap.observacao !== -1) row[colMap.observacao] = saleData.observacao || "";
  if (colMap.comissao !== -1) row[colMap.comissao] = saleData.comissao || "0,00";
  if (colMap.lucro !== -1) row[colMap.lucro] = saleData.lucro || "0,00";
  if (colMap.id !== -1) row[colMap.id] = saleData.id || "";

  return row;
}

function insertSaleRowByMap(sheet, colMap, saleData) {
  var row = buildSaleRowArray(colMap, saleData);
  sheet.insertRowBefore(2);
  sheet.getRange(2, 1, 1, row.length).setValues([row]);
}

function updateSaleRowByMap(sheet, colMap, rowNum, editData, existingRow) {
  var row = existingRow ? existingRow.slice(0, colMap.headersCount) : new Array(colMap.headersCount);
  
  if (colMap.data !== -1 && editData.dateString !== undefined) row[colMap.data] = editData.dateString;
  if (colMap.vendedor !== -1 && editData.vendedor !== undefined) row[colMap.vendedor] = editData.vendedor;
  if (colMap.filial !== -1 && editData.filial !== undefined) row[colMap.filial] = editData.filial;
  if (colMap.qtd !== -1 && editData.qtd !== undefined) row[colMap.qtd] = editData.qtd;
  if (colMap.sku !== -1 && editData.sku !== undefined) row[colMap.sku] = editData.sku;
  if (colMap.precoUnitario !== -1 && editData.precoUnitario !== undefined) row[colMap.precoUnitario] = editData.precoUnitario;
  if (colMap.precoTotal !== -1 && editData.precoTotal !== undefined) row[colMap.precoTotal] = editData.precoTotal;
  if (colMap.preco !== -1 && editData.preco !== undefined) row[colMap.preco] = editData.preco;
  if (colMap.produto !== -1 && editData.produto !== undefined) row[colMap.produto] = editData.produto;
  if (colMap.cliente !== -1 && editData.cliente !== undefined) row[colMap.cliente] = editData.cliente;
  if (colMap.contato !== -1 && editData.contato !== undefined) row[colMap.contato] = editData.contato;
  if (colMap.endereco !== -1 && editData.endereco !== undefined) row[colMap.endereco] = editData.endereco;
  if (colMap.frete !== -1 && editData.frete !== undefined) row[colMap.frete] = editData.frete;
  if (colMap.pagamento !== -1 && editData.pagamento !== undefined) row[colMap.pagamento] = editData.pagamento;
  if (colMap.observacao !== -1 && editData.observacao !== undefined) row[colMap.observacao] = editData.observacao;
  if (colMap.comissao !== -1 && editData.comissao !== undefined) row[colMap.comissao] = editData.comissao;
  if (colMap.lucro !== -1 && editData.lucro !== undefined) row[colMap.lucro] = editData.lucro;
  if (colMap.id !== -1 && editData.id !== undefined) row[colMap.id] = editData.id;

  sheet.getRange(rowNum, 1, 1, row.length).setValues([row]);
}

/**
 * Função utilitária manual: caso você queira criar ou formatar as abas "V" e "P"
 * diretamente pelo editor do Apps Script sem precisar registrar uma venda.
 * Basta selecionar "setupSheets" no menu superior de funções e clicar em "Executar".
 */
function setupSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAMES.SALES) || ss.getSheetByName("Vendas") || ss.getSheetByName("vendas");
  if (sheet) {
    cleanUpSalesHeaders(sheet);
  } else {
    sheet = getSalesSheet();
  }
  var prodsSheet = getProductsSheet();
  SpreadsheetApp.getUi().alert("✅ Aba de Vendas ('V') normalizada com os cabeçalhos oficiais: Data/Hora, Vendedor, Local, Qtd, SKU, Preço Unitário (R$), Preço Total (R$), Produto, Cliente, Contato, Endereço, Frete, Pagamento, Observação, Comissão (R$), Lucro (R$), ID Venda!");
}

// Localiza ou cria a aba de Vendas ("V" ou "Vendas")
function getSalesSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAMES.SALES) || ss.getSheetByName("Vendas") || ss.getSheetByName("vendas");
  var headers = [
    "Data/Hora", "Vendedor", "Local", "Qtd", "SKU", "Preço Unitário (R$)", "Preço Total (R$)", 
    "Produto", "Cliente", "Contato", "Endereço", "Frete", 
    "Pagamento", "Observação", "Comissão (R$)", "Lucro (R$)", "ID Venda"
  ];

  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAMES.SALES);
    sheet.appendRow(headers);
    formatHeaderRow(sheet, headers.length);
  } else {
    cleanUpSalesHeaders(sheet);
  }
  return sheet;
}

function ensureSalesHeadersLayout(sheet) {
  cleanUpSalesHeaders(sheet);
}

// Localiza ou cria a aba Produtos (prioriza "P", depois "Produtos")
function getProductsSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("P") || ss.getSheetByName("p") || ss.getSheetByName(SHEET_NAMES.PRODUCTS) || ss.getSheetByName("Produtos");
  var headers = ["SKU", "Nome do Produto", "Preço Venda (R$)", "Custo (R$)"];

  if (!sheet) {
    sheet = ss.insertSheet("P");
    sheet.appendRow(headers);
    formatHeaderRow(sheet, headers.length);
  }
  return sheet;
}

function formatHeaderRow(sheet, numCols) {
  var range = sheet.getRange(1, 1, 1, numCols);
  range.setFontWeight("bold");
  range.setBackground("#5925dc");
  range.setFontColor("#ffffff");
  sheet.setFrozenRows(1);
}

function readProductsFromSheet() {
  var sheet = getProductsSheet();
  var values = sheet.getDataRange().getValues();
  if (values.length <= 1) return [];

  var headers = values[0].map(function(h) { return String(h || "").toLowerCase().trim(); });
  
  // Detecção inteligente de colunas baseada no layout da aba P: [SKU, Nome do Produto, Preço Venda (R$), Custo (R$)]
  var idxSku = headers.indexOf("sku");
  if (idxSku === -1) idxSku = 0; // Coluna A padrão

  var idxProd = headers.findIndex(function(h) { return h.indexOf("nome") !== -1 || h.indexOf("prod") !== -1; });
  if (idxProd === -1) idxProd = 1; // Coluna B padrão

  var idxPreco = headers.findIndex(function(h) { return h.indexOf("preço") !== -1 || h.indexOf("preco") !== -1 || h.indexOf("venda") !== -1 || h.indexOf("valor") !== -1; });
  if (idxPreco === -1) idxPreco = 2; // Coluna C padrão

  var idxCusto = headers.findIndex(function(h) { return h.indexOf("custo") !== -1 || h.indexOf("cust") !== -1; });
  if (idxCusto === -1 && headers.length > 3) idxCusto = 3; // Coluna D padrão

  var prods = [];
  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    var skuVal = idxSku !== -1 ? String(row[idxSku] || "").trim() : "";
    var nameVal = idxProd !== -1 ? String(row[idxProd] || "").trim() : "";
    
    // Se a linha estiver completamente vazia, pula
    if (!nameVal && !skuVal) continue;

    // Se o SKU estiver preenchido mas o nome vazio, usa o SKU como nome e vice-versa
    if (!nameVal) nameVal = skuVal;
    if (!skuVal) skuVal = nameVal;

    // Trata formatações numéricas como R$ 30,00 ou números diretos
    var precoVal = "0,00";
    if (idxPreco !== -1 && row[idxPreco] !== "" && row[idxPreco] !== undefined) {
      if (typeof row[idxPreco] === "number") {
        precoVal = row[idxPreco].toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      } else {
        precoVal = String(row[idxPreco]).replace("R$", "").trim();
      }
    }

    var custoVal = "";
    if (idxCusto !== -1 && row[idxCusto] !== "" && row[idxCusto] !== undefined) {
      if (typeof row[idxCusto] === "number") {
        custoVal = row[idxCusto].toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      } else {
        custoVal = String(row[idxCusto]).replace("R$", "").trim();
      }
    }

    var baseVal = precoVal;
    var idVal = skuVal || ("prod-" + i);

    prods.push({
      id: idVal,
      sku: skuVal,
      name: nameVal,
      product: nameVal,
      price: precoVal,
      cost: custoVal,
      basePrice: baseVal,
      category: "Geral",
      stock: ""
    });
  }
  return prods;
}

function upsertSingleProduct(prod) {
  var sheet = getProductsSheet();
  var values = sheet.getDataRange().getValues();
  var headers = values[0].map(function(h) { return String(h || "").toLowerCase().trim(); });

  var idxSku = headers.indexOf("sku") !== -1 ? headers.indexOf("sku") : 0;
  var idxProd = headers.findIndex(function(h) { return h.indexOf("nome") !== -1 || h.indexOf("prod") !== -1; });
  if (idxProd === -1) idxProd = 1;

  var idxPreco = headers.findIndex(function(h) { return h.indexOf("preço") !== -1 || h.indexOf("preco") !== -1 || h.indexOf("venda") !== -1; });
  if (idxPreco === -1) idxPreco = 2;

  var idxCusto = headers.findIndex(function(h) { return h.indexOf("custo") !== -1; });
  if (idxCusto === -1 && headers.length > 3) idxCusto = 3;

  var targetSku = String(prod.sku || "").toUpperCase().trim();
  var targetName = String(prod.name || prod.product || "").toLowerCase().trim();

  var rowIndex = -1;
  for (var i = 1; i < values.length; i++) {
    var rSku = idxSku !== -1 ? String(values[i][idxSku]).toUpperCase().trim() : "";
    var rName = idxProd !== -1 ? String(values[i][idxProd]).toLowerCase().trim() : "";

    if ((targetSku && rSku === targetSku) || (targetName && rName === targetName)) {
      rowIndex = i + 1;
      break;
    }
  }

  var formattedPrice = prod.price !== undefined ? String(prod.price).replace("R$", "").trim() : "0,00";
  var formattedCost = prod.cost !== undefined ? String(prod.cost).replace("R$", "").trim() : "";

  if (rowIndex > 0) {
    if (idxSku !== -1 && prod.sku) sheet.getRange(rowIndex, idxSku + 1).setValue(prod.sku);
    if (idxProd !== -1 && (prod.name || prod.product)) sheet.getRange(rowIndex, idxProd + 1).setValue(prod.name || prod.product);
    if (idxPreco !== -1 && prod.price !== undefined) sheet.getRange(rowIndex, idxPreco + 1).setValue(formattedPrice);
    if (idxCusto !== -1 && prod.cost !== undefined) sheet.getRange(rowIndex, idxCusto + 1).setValue(formattedCost);
  } else {
    sheet.appendRow([
      prod.sku || "",
      prod.name || prod.product || "",
      formattedPrice,
      formattedCost
    ]);
  }
}

function deleteProductFromSheet(prodInfo) {
  var sheet = getProductsSheet();
  var values = sheet.getDataRange().getValues();
  if (values.length <= 1) return;

  var sku = String((prodInfo && (prodInfo.sku || prodInfo.id)) || "").toUpperCase().trim();
  var name = String((prodInfo && (prodInfo.name || prodInfo.product)) || "").toLowerCase().trim();

  var headers = values[0].map(function(h) { return String(h || "").toLowerCase().trim(); });
  var idxSku = headers.indexOf("sku") !== -1 ? headers.indexOf("sku") : 0;
  var idxProd = headers.findIndex(function(h) { return h.indexOf("nome") !== -1 || h.indexOf("prod") !== -1; });
  if (idxProd === -1) idxProd = 1;

  for (var i = 1; i < values.length; i++) {
    var rSku = idxSku !== -1 ? String(values[i][idxSku]).toUpperCase().trim() : "";
    var rName = idxProd !== -1 ? String(values[i][idxProd]).toLowerCase().trim() : "";
    if ((sku && rSku === sku) || (name && rName === name)) {
      sheet.deleteRow(i + 1);
      return;
    }
  }
}

function readSalesFromSheet() {
  var sheet = getSalesSheet();
  var values = sheet.getDataRange().getValues();
  if (values.length <= 1) return [];

  var colMap = getSalesColumnMap(sheet);

  var sales = [];
  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    if (!row[0] && !row[1] && !row[2] && !row[3]) continue;

    var rawDate = colMap.data !== -1 ? row[colMap.data] : row[0];
    var dateFormatted = "";
    if (Object.prototype.toString.call(rawDate) === "[object Date]" || rawDate instanceof Date) {
      dateFormatted = Utilities.formatDate(rawDate, Session.getScriptTimeZone() || "America/Sao_Paulo", "dd/MM/yyyy HH:mm");
    } else {
      dateFormatted = String(rawDate || "");
    }

    var vendedor = colMap.vendedor !== -1 ? String(row[colMap.vendedor] || "") : "";
    var filial = colMap.filial !== -1 ? String(row[colMap.filial] || "GRU").trim() : "GRU";
    var qtd = colMap.qtd !== -1 ? (parseInt(row[colMap.qtd], 10) || 1) : 1;
    var sku = colMap.sku !== -1 ? String(row[colMap.sku] || "") : "";
    var precoUnitario = colMap.precoUnitario !== -1 ? String(row[colMap.precoUnitario] || "") : "";
    var precoTotal = colMap.precoTotal !== -1 ? String(row[colMap.precoTotal] || "") : "";
    var produto = colMap.produto !== -1 ? String(row[colMap.produto] || "") : "";
    var preco = colMap.preco !== -1 ? String(row[colMap.preco] || "0,00") : "0,00";
    if (!precoUnitario && preco) precoUnitario = preco;
    if (!precoTotal) precoTotal = preco;

    var cliente = colMap.cliente !== -1 ? String(row[colMap.cliente] || "") : "";
    var contato = colMap.contato !== -1 ? String(row[colMap.contato] || "") : "";
    var endereco = colMap.endereco !== -1 ? String(row[colMap.endereco] || "") : "";
    var frete = colMap.frete !== -1 ? String(row[colMap.frete] || "") : "";
    var pagamento = colMap.pagamento !== -1 ? String(row[colMap.pagamento] || "") : "";
    var observacao = colMap.observacao !== -1 ? String(row[colMap.observacao] || "") : "";
    var comissao = colMap.comissao !== -1 ? String(row[colMap.comissao] || "0,00") : "0,00";
    var lucro = colMap.lucro !== -1 ? String(row[colMap.lucro] || "0,00") : "0,00";
    var saleId = (colMap.id !== -1 && row[colMap.id]) ? String(row[colMap.id]) : ("sale-" + i);

    sales.push({
      id: saleId,
      dateString: dateFormatted,
      vendedor: vendedor,
      filial: filial,
      qtd: qtd,
      sku: sku,
      precoUnitario: precoUnitario,
      precoTotal: precoTotal,
      produto: produto,
      preco: precoUnitario || preco,
      cliente: cliente,
      contato: contato,
      endereco: endereco,
      frete: frete,
      pagamento: pagamento,
      observacao: observacao,
      comissao: comissao,
      lucro: lucro
    });
  }
  return sales;
}

function createJsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
// FIM DO ARQUIVO
