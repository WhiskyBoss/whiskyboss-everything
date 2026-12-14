/* WhiskyBoss Everything — AI 實驗室：自然語言處理玩具（中英雙語）
 * 純邏輯、無 DOM、零外部相依。包含分詞、BPE、TF-IDF/BM25 搜尋、
 * 情感分析、Naive Bayes、Markov 生成、聊天機器人、詞向量（PPMI+SVD
 * 與 skip-gram 教學版）、摘要、關鍵字、LDA 主題模型（示意/教學）、
 * 拼字校正、詞性標註、命名實體、語言偵測等。所有隨機過程皆可播種重現。
 * 注意：內建語料與詞典為教學示意，非官方資料；威士忌相關回覆附飲酒年齡提示。
 */
var KOS = globalThis.KOS || (globalThis.KOS = {});
(function () {
  'use strict';
  KOS.ai = KOS.ai || {};

  /* ============================================================
   * 0. 基礎工具：播種亂數、雜湊、向量運算、頻率統計
   * ============================================================ */

  // mulberry32：小型快速的播種偽亂數產生器，回傳 [0,1) 函式
  function makeRng(seed) {
    var a = (seed == null ? 42 : seed) >>> 0;
    if (a === 0) a = 0x9e3779b9;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // 字串雜湊（FNV-1a 32-bit），供 SimHash / 播種使用
  function hashString(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  function clamp(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }
  function sum(arr) { var s = 0; for (var i = 0; i < arr.length; i++) s += arr[i]; return s; }
  function mean(arr) { return arr.length ? sum(arr) / arr.length : 0; }

  function variance(arr) {
    if (!arr.length) return 0;
    var m = mean(arr), s = 0;
    for (var i = 0; i < arr.length; i++) s += (arr[i] - m) * (arr[i] - m);
    return s / arr.length;
  }

  function stddev(arr) { return Math.sqrt(variance(arr)); }

  function shuffle(arr, rng) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function choice(arr, rng) {
    if (!arr.length) return null;
    return arr[Math.floor(rng() * arr.length)];
  }

  // 依權重抽樣：weights 與 items 等長，回傳索引
  function weightedIndex(weights, rng) {
    var total = sum(weights);
    if (total <= 0) return Math.floor(rng() * weights.length);
    var r = rng() * total;
    for (var i = 0; i < weights.length; i++) {
      r -= weights[i];
      if (r <= 0) return i;
    }
    return weights.length - 1;
  }

  function dot(a, b) {
    var s = 0, n = Math.min(a.length, b.length);
    for (var i = 0; i < n; i++) s += a[i] * b[i];
    return s;
  }

  function norm(a) { return Math.sqrt(dot(a, a)); }

  function normalizeVec(a) {
    var n = norm(a);
    if (n === 0) return a.slice();
    return a.map(function (x) { return x / n; });
  }

  function cosine(a, b) {
    var na = norm(a), nb = norm(b);
    if (na === 0 || nb === 0) return 0;
    return dot(a, b) / (na * nb);
  }

  function euclidean(a, b) {
    var s = 0, n = Math.min(a.length, b.length);
    for (var i = 0; i < n; i++) { var d = a[i] - b[i]; s += d * d; }
    return Math.sqrt(s);
  }

  function addVec(a, b, scale) {
    var s = scale == null ? 1 : scale, out = new Array(a.length);
    for (var i = 0; i < a.length; i++) out[i] = a[i] + s * (b[i] || 0);
    return out;
  }

  // 稀疏向量（物件 map）餘弦相似度
  function sparseCosine(a, b) {
    var dotAB = 0, na = 0, nb = 0, k;
    for (k in a) { na += a[k] * a[k]; if (b[k]) dotAB += a[k] * b[k]; }
    for (k in b) nb += b[k] * b[k];
    if (na === 0 || nb === 0) return 0;
    return dotAB / (Math.sqrt(na) * Math.sqrt(nb));
  }

  function freqMap(tokens) {
    var m = {};
    for (var i = 0; i < tokens.length; i++) m[tokens[i]] = (m[tokens[i]] || 0) + 1;
    return m;
  }

  // 頻率表轉排序陣列 [{token, count}]，同頻以字典序穩定排序
  function sortedFreq(tokens) {
    var m = freqMap(tokens), out = [];
    for (var k in m) out.push({ token: k, count: m[k] });
    out.sort(function (x, y) {
      if (y.count !== x.count) return y.count - x.count;
      return x.token < y.token ? -1 : 1;
    });
    return out;
  }

  function unique(arr) {
    var seen = {}, out = [];
    for (var i = 0; i < arr.length; i++) {
      if (!seen[arr[i]]) { seen[arr[i]] = true; out.push(arr[i]); }
    }
    return out;
  }

  function topK(scored, k) {
    return scored.slice().sort(function (a, b) { return b.score - a.score; }).slice(0, k);
  }

  function isCJK(ch) {
    var c = ch.charCodeAt(0);
    return (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) ||
           (c >= 0xf900 && c <= 0xfaff);
  }
  function isKana(ch) { var c = ch.charCodeAt(0); return c >= 0x3040 && c <= 0x30ff; }
  function isHangul(ch) { var c = ch.charCodeAt(0); return c >= 0xac00 && c <= 0xd7a3; }
  function isLatin(ch) { return /[A-Za-zÀ-ÿ]/.test(ch); }
  function isDigitCh(ch) { return ch >= '0' && ch <= '9'; }

  function countWhere(str, pred) {
    var n = 0;
    for (var i = 0; i < str.length; i++) if (pred(str[i])) n++;
    return n;
  }

  /* ============================================================
   * 1. 內建詞典與語料（教學示意，皆被下方演算法實際使用）
   * ============================================================ */

  // 中文常用詞詞典：最大匹配分詞 / POS / 關鍵字共用（數百詞）
  var ZH_DICT = [
    '台灣', '臺灣', '台北', '臺北', '台中', '台南', '高雄', '新竹', '基隆', '嘉義',
    '宜蘭', '花蓮', '台東', '南投', '彰化', '雲林', '屏東', '桃園', '苗栗', '澎湖',
    '金門', '馬祖', '綠島', '蘭嶼', '阿里山', '玉山', '日月潭', '太魯閣', '墾丁', '九份',
    '淡水', '夜市', '珍珠奶茶', '手搖飲', '小吃', '牛肉麵', '滷肉飯', '臭豆腐', '蚵仔煎', '雞排',
    '芒果冰', '鳳梨酥', '太陽餅', '貢丸', '米粉', '茶葉', '高山茶', '烏龍茶', '咖啡', '威士忌',
    '單一麥芽', '酒廠', '蒸餾', '橡木桶', '雪莉桶', '波本桶', '泥煤', '煙燻', '果香', '花香',
    '蜂蜜', '香草', '巧克力', '口感', '餘韻', '香氣', '品飲', '調酒', '啤酒', '葡萄酒',
    '電腦', '程式', '程式設計', '軟體', '硬體', '人工智慧', '機器學習', '深度學習', '神經網路', '演算法',
    '資料', '資料庫', '網路', '網際網路', '手機', '智慧型手機', '晶片', '半導體', '伺服器', '雲端',
    '瀏覽器', '網站', '搜尋引擎', '自然語言', '語言模型', '聊天機器人', '影像辨識', '語音辨識', '大數據', '區塊鏈',
    '科學', '物理', '化學', '生物', '數學', '天文', '地球', '宇宙', '星球', '太陽',
    '月亮', '星星', '銀河', '黑洞', '重力', '能量', '原子', '分子', '細胞', '基因',
    '演化', '物種', '生態', '環境', '氣候', '天氣', '颱風', '地震', '雨量', '溫度',
    '濕度', '風速', '海洋', '山脈', '河流', '森林', '湖泊', '島嶼', '火山', '溫泉',
    '學校', '大學', '學生', '老師', '教授', '課程', '考試', '學習', '教育', '研究',
    '論文', '圖書館', '教室', '作業', '畢業', '學位', '知識', '歷史', '文化', '藝術',
    '音樂', '電影', '小說', '詩歌', '繪畫', '攝影', '舞蹈', '戲劇', '文學', '哲學',
    '經濟', '市場', '股票', '投資', '銀行', '公司', '企業', '產品', '價格', '消費',
    '貿易', '產業', '農業', '工業', '服務業', '觀光', '旅遊', '飯店', '餐廳', '交通',
    '火車', '捷運', '公車', '飛機', '機場', '港口', '橋梁', '道路', '自行車', '機車',
    '汽車', '高鐵', '台鐵', '車站', '地圖', '城市', '鄉村', '社區', '公園', '博物館',
    '醫院', '醫生', '健康', '運動', '跑步', '游泳', '籃球', '棒球', '足球', '登山',
    '露營', '釣魚', '衝浪', '潛水', '瑜伽', '健身', '飲食', '睡眠', '壓力', '快樂',
    '幸福', '朋友', '家人', '父母', '孩子', '老師', '同事', '社會', '政府', '法律',
    '民主', '自由', '人權', '選舉', '政策', '國際', '世界', '國家', '人民', '生活',
    '工作', '時間', '今天', '明天', '昨天', '早上', '晚上', '下午', '中午', '週末',
    '星期', '月份', '季節', '春天', '夏天', '秋天', '冬天', '早晨', '黃昏', '夜晚',
    '喜歡', '討厭', '希望', '覺得', '認為', '知道', '了解', '發現', '開始', '結束',
    '進行', '發展', '改變', '成長', '進步', '成功', '失敗', '努力', '挑戰', '機會',
    '問題', '方法', '方式', '結果', '原因', '影響', '關係', '重要', '主要', '基本',
    '一般', '特殊', '不同', '相同', '新的', '舊的', '大的', '小的', '多的', '少的',
    '美麗', '漂亮', '聰明', '勇敢', '善良', '熱情', '冷靜', '認真', '努力', '開心',
    '難過', '生氣', '害怕', '驚訝', '興奮', '疲倦', '舒服', '方便', '便宜', '昂貴',
    '好吃', '好喝', '好玩', '有趣', '無聊', '精彩', '優秀', '完美', '糟糕', '可怕',
    '謝謝', '請問', '你好', '早安', '晚安', '再見', '對不起', '沒關係', '歡迎', '恭喜',
    '我們', '你們', '他們', '自己', '大家', '有人', '什麼', '為什麼', '怎麼', '哪裡',
    '時候', '地方', '東西', '事情', '方式', '方面', '部分', '全部', '其他', '每個',
    '這個', '那個', '這些', '那些', '一個', '一些', '很多', '很少', '非常', '十分',
    '真的', '可能', '應該', '需要', '想要', '可以', '能夠', '必須', '已經', '正在',
    '將要', '曾經', '總是', '常常', '有時', '很少', '從來', '馬上', '立刻', '慢慢',
    '快速', '一起', '獨自', '互相', '彼此', '之間', '之內', '之外', '以上', '以下',
    '之前', '之後', '同時', '此外', '因此', '所以', '因為', '但是', '然而', '雖然',
    '如果', '假如', '只要', '只有', '無論', '不管', '不僅', '而且', '或者', '還是',
    '自然語言處理', '機器翻譯', '文本分類', '情感分析', '關鍵字', '摘要', '主題模型', '詞向量', '分詞', '語料庫',
    '訓練', '模型', '參數', '特徵', '向量', '矩陣', '機率', '統計', '分類', '預測',
    '生成', '文本', '句子', '詞彙', '語法', '語意', '上下文', '注意力', 'Transformer', '編碼器',
    '解碼器', '嵌入', '維度', '相似度', '距離', '群集', '迴歸', '最佳化', '梯度', '損失函數',
    '半導體產業', '積體電路', '晶圓', '封裝', '測試', '設計', '製造', '供應鏈', '出口', '進口',
    '夜市文化', '美食', '小籠包', '鼎泰豐', '士林夜市', '饒河夜市', '逢甲夜市', '花園夜市', '六合夜市', '東大門夜市',
    '中央山脈', '雪山', '合歡山', '清境', '武陵', '奧萬大', '溪頭', '杉林溪', '奮起湖', '奮起湖便當',
    '蘇格蘭', '愛爾蘭', '日本威士忌', '美國威士忌', '加拿大', '印度', '澳洲', '法國', '德國', '英國',
    '美國', '日本', '韓國', '中國', '香港', '新加坡', '泰國', '越南', '馬來西亞', '印尼',
    '春節', '中秋節', '端午節', '元宵節', '清明節', '母親節', '父親節', '生日', '婚禮', '慶典',
    '廟宇', '教堂', '信仰', '宗教', '佛教', '道教', '基督教', '媽祖', '土地公', '月老',
    '原住民', '客家人', '閩南', '外省', '新住民', '多元文化', '語言', '台語', '客家話', '原住民語',
    '中文', '英文', '日文', '韓文', '法文', '德文', '西班牙文', '翻譯', '字典', '文法',
    '早上好', '下午好', '晚安好', '不好意思', '辛苦了', '加油', '沒問題', '當然', '好的', '是的',
    '不是', '沒有', '不會', '不能', '不要', '不用', '不必', '不錯', '不錯吃', '還不錯',
    '超級', '極其', '相當', '比較', '更', '最', '太', '真', '好', '棒',
    '讚', '推', '必吃', '必去', '推薦', '值得', '划算', '超值', '限量', '熱門',
    '排隊', '人氣', '打卡', '景點', '行程', '住宿', '民宿', '青旅', '露營區', '步道',
    '瀑布', '峽谷', '海岸', '沙灘', '燈塔', '老街', '古蹟', '歷史建築', '眷村', '漁港'
  ];

  var ZH_DICT_SET = {};
  var ZH_MAX_LEN = 0;
  ZH_DICT.forEach(function (w) {
    ZH_DICT_SET[w] = true;
    if (w.length > ZH_MAX_LEN) ZH_MAX_LEN = w.length;
  });

  var ZH_STOPWORDS = [
    '的', '了', '是', '在', '我', '有', '和', '人', '這', '中', '大', '為', '上', '個', '國', '我', '以', '要', '他',
    '時', '來', '用', '們', '生', '到', '作', '地', '於', '出', '就', '分', '對', '成', '會', '可', '主', '發', '年',
    '動', '同', '工', '也', '能', '下', '過', '子', '說', '產', '種', '面', '而', '方', '後', '多', '定', '行', '學',
    '法', '所', '民', '得', '經', '十', '三', '之', '進', '著', '等', '部', '度', '家', '電', '力', '裡', '如', '水',
    '化', '高', '自', '二', '理', '起', '小', '物', '現', '實', '加', '量', '都', '兩', '體', '制', '機', '當', '使',
    '點', '從', '業', '本', '去', '把', '性', '好', '應', '開', '它', '合', '還', '因', '由', '其', '些', '然', '前',
    '外', '天', '政', '四', '日', '那', '社', '義', '事', '平', '形', '相', '全', '表', '間', '樣', '與', '關', '各',
    '重新', '內', '數', '正', '心', '反', '你', '明', '看', '原', '又', '麼', '利', '比', '或', '但', '質', '氣', '第',
    '向', '道', '命', '此', '變', '條', '只', '沒', '結', '解', '問', '意', '建', '月', '公', '無', '系', '軍', '很',
    '情', '者', '最', '立', '代', '想', '已', '通', '並', '提', '直', '題', '黨', '程', '展', '五', '果', '料', '象',
    '員', '革', '位', '入', '常', '文', '總', '次', '品', '式', '活', '設', '及', '管', '特', '件', '長', '求', '老',
    '頭', '基', '資', '邊', '流', '路', '級', '少', '圖', '山', '統', '接', '知', '較', '將', '組', '見', '計', '別',
    '她', '手', '角', '期', '根', '論', '運', '農', '指', '幾', '九', '區', '強', '放', '決', '西', '被', '干', '做',
    '必', '戰', '先', '回', '則', '任', '取', '據', '處', '隊', '南', '給', '光', '門', '即', '保', '治', '北', '造',
    '百', '規', '熱', '領', '七', '海', '口', '東', '導', '器', '壓', '志', '世', '金', '增', '爭', '濟', '階', '油',
    '思', '術', '極', '交', '受', '聯', '什', '認', '六', '共', '權', '收', '證', '改', '清', '己', '美', '再', '採',
    '轉', '更', '單', '風', '切', '打', '白', '教', '速', '花', '帶', '安', '場', '身', '車', '例', '真', '務', '具',
    '萬', '每', '目', '至', '達', '走', '積', '示', '議', '聲', '報', '鬥', '完', '類', '八', '離', '華', '名', '確',
    '才', '科', '張', '信', '馬', '節', '話', '米', '整', '空', '元', '況', '今', '集', '溫', '傳', '土', '許', '步',
    '群', '廣', '石', '記', '需', '段', '研', '界', '拉', '林', '律', '叫', '且', '究', '觀', '越', '織', '裝', '影',
    '算', '低', '持', '音', '眾', '書', '布', '復', '容', '兒', '須', '際', '商', '非', '驗', '連', '斷', '深', '難',
    '近', '礦', '千', '周', '委', '素', '技', '備', '半', '辦', '青', '省', '列', '習', '響', '約', '支', '般', '史',
    '感', '勞', '便', '團', '往', '酸', '歷', '市', '克', '何', '除', '消', '構', '府', '稱', '太', '準', '精', '值',
    '號', '率', '族', '維', '劃', '選', '標', '寫', '存', '候', '毛', '親', '快', '效', '斯', '院', '查', '江', '型',
    '眼', '王', '按', '格', '養', '易', '置', '派', '層', '片', '始', '卻', '專', '狀', '育', '廠', '京', '識', '適',
    '屬', '圓', '包', '火', '住', '調', '滿', '縣', '局', '照', '參', '紅', '細', '引', '聽', '該', '鐵', '價', '嚴',
    '首', '底', '液', '官', '德', '隨', '病', '蘇', '失', '爾', '死', '講', '配', '女', '黃', '推', '顯', '談', '罪',
    '神', '藝', '呢', '席', '含', '企', '望', '密', '批', '營', '項', '防', '舉', '球', '英', '氧', '勢', '告', '李',
    '台', '落', '木', '幫', '輪', '破', '亞', '師', '圍', '注', '遠', '字', '材', '排', '供', '河', '態', '封', '另',
    '施', '減', '樹', '溶', '怎', '止', '案', '言', '士', '均', '武', '固', '葉', '魚', '波', '視', '僅', '費', '緊',
    '愛', '左', '章', '早', '朝', '害', '續', '輕', '服', '試', '食', '充', '兵', '源', '判', '護', '司', '足', '某',
    '練', '差', '致', '板', '田', '降', '黑', '犯', '屬', '擊', '範', '繼', '興', '似', '餘', '堅', '曲', '輸', '修',
    '的', '一', '是', '在', '不', '了', '有', '和', '人', '這', '中', '大', '為', '上', '個', '國', '我', '以', '要', '他',
    '們', '這', '那', '就', '也', '都', '而', '及', '與', '或', '一個', '沒有', '我們', '你們', '他們', '自己', '什麼',
    '為什麼', '怎麼', '哪裡', '時候', '這個', '那個', '這些', '那些', '可以', '能夠', '應該', '需要', '已經', '正在',
    '非常', '十分', '真的', '可能', '比較', '但是', '然而', '因為', '所以', '如果', '雖然', '而且', '或者', '還是'
  ];

  var EN_STOPWORDS = [
    'the', 'be', 'to', 'of', 'and', 'a', 'in', 'that', 'it', 'was', 'for', 'on', 'are', 'as', 'with', 'his', 'they',
    'i', 'at', 'be', 'this', 'have', 'from', 'or', 'one', 'had', 'by', 'word', 'but', 'not', 'what', 'all', 'were',
    'we', 'when', 'your', 'can', 'said', 'there', 'use', 'an', 'each', 'which', 'she', 'do', 'how', 'their', 'if',
    'will', 'up', 'other', 'about', 'out', 'many', 'then', 'them', 'these', 'so', 'some', 'her', 'would', 'make',
    'like', 'him', 'into', 'time', 'has', 'look', 'two', 'more', 'write', 'go', 'see', 'number', 'no', 'way', 'could',
    'people', 'my', 'than', 'first', 'water', 'been', 'call', 'who', 'oil', 'its', 'now', 'find', 'long', 'down',
    'day', 'did', 'get', 'come', 'made', 'may', 'part', 'over', 'new', 'sound', 'take', 'only', 'little', 'work',
    'know', 'place', 'year', 'live', 'me', 'back', 'give', 'most', 'very', 'after', 'thing', 'our', 'just', 'name',
    'good', 'sentence', 'man', 'think', 'say', 'great', 'where', 'help', 'through', 'much', 'before', 'line', 'right',
    'too', 'mean', 'old', 'any', 'same', 'tell', 'boy', 'follow', 'came', 'want', 'show', 'also', 'around', 'form',
    'three', 'small', 'set', 'put', 'end', 'does', 'another', 'well', 'large', 'must', 'big', 'even', 'such', 'because',
    'turn', 'here', 'why', 'ask', 'went', 'men', 'read', 'need', 'land', 'different', 'home', 'us', 'move', 'try',
    'kind', 'hand', 'picture', 'again', 'change', 'off', 'play', 'spell', 'air', 'away', 'animal', 'house', 'point',
    'page', 'letter', 'mother', 'answer', 'found', 'study', 'still', 'learn', 'should', 'world', 'high', 'every',
    'near', 'add', 'food', 'between', 'own', 'below', 'country', 'plant', 'last', 'school', 'father', 'keep', 'tree',
    'never', 'start', 'city', 'earth', 'eye', 'light', 'thought', 'head', 'under', 'story', 'saw', 'left', 'few',
    'while', 'along', 'might', 'close', 'something', 'seem', 'next', 'hard', 'open', 'example', 'begin', 'life',
    'always', 'those', 'both', 'paper', 'together', 'got', 'group', 'often', 'run', 'am', 'is', 'are', 'was', 'were',
    'been', 'being', 'have', 'has', 'had', 'having', 'do', 'does', 'did', 'doing', 'would', 'should', 'could', 'ought',
    'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'him', 'her', 'us', 'them', 'my', 'your', 'his', 'its', 'our',
    'their', 'mine', 'yours', 'hers', 'ours', 'theirs', 'this', 'that', 'these', 'those', 'am', 'an', 'the', 'and',
    'but', 'if', 'or', 'because', 'as', 'until', 'while', 'of', 'at', 'by', 'for', 'with', 'about', 'against', 'between',
    'into', 'through', 'during', 'before', 'after', 'above', 'below', 'to', 'from', 'up', 'down', 'in', 'out', 'on',
    'off', 'over', 'under', 'again', 'further', 'then', 'once', 'here', 'there', 'when', 'where', 'why', 'how', 'all',
    'any', 'both', 'each', 'few', 'more', 'most', 'other', 'some', 'such', 'no', 'nor', 'not', 'only', 'own', 'same',
    'so', 'than', 'too', 'very', 's', 't', 'can', 'will', 'just', 'don', 'should', 'now'
  ];

  function toSet(arr) {
    var s = {};
    arr.forEach(function (x) { s[x] = true; });
    return s;
  }
  var ZH_STOP_SET = toSet(ZH_STOPWORDS);
  var EN_STOP_SET = toSet(EN_STOPWORDS);

  function isStopword(token) {
    var t = String(token).toLowerCase();
    return !!(ZH_STOP_SET[token] || EN_STOP_SET[t]);
  }

  function removeStopwords(tokens) {
    return tokens.filter(function (t) {
      // 情感詞（如 good / 好）即使在停用字表也保留，避免分類特徵遺失
      if (typeof SENTIMENT_EN !== 'undefined' && SENTIMENT_EN[String(t).toLowerCase()] != null) return true;
      if (typeof SENTIMENT_ZH !== 'undefined' && SENTIMENT_ZH[t] != null) return true;
      return !isStopword(t);
    });
  }

  /* ---- 內建語料庫：36 篇短文（台灣 / 威士忌 / 科技 / 科學），教學示意 ---- */
  var CORPUS = [
    { id: 'tw-night-market', title: '台灣夜市文化', topic: 'taiwan',
      text: '台灣的夜市是美食與生活的縮影。士林夜市、饒河夜市與逢甲夜市都有雞排、珍珠奶茶、臭豆腐與蚵仔煎。夜市小吃價格便宜，種類豐富，吸引許多觀光客來台灣旅遊。夜市文化也展現台灣人的熱情與創意。' },
    { id: 'tw-mountains', title: '台灣高山', topic: 'taiwan',
      text: '台灣多山，中央山脈縱貫南北，玉山是東北亞最高峰。阿里山有森林鐵路與日出雲海，合歡山可以看星星與雪景。登山步道眾多，登山客要注意天氣變化與高山症。台灣高山生態豐富，有許多特有物種。' },
    { id: 'tw-tea', title: '台灣高山茶', topic: 'taiwan',
      text: '台灣高山茶聞名世界，阿里山與梨山出產烏龍茶。茶葉在高海拔雲霧中生長，香氣清雅，口感甘甜。泡茶是台灣生活文化的一部分，茶館與茶藝也吸引國際旅客。高山茶需要好的水質與溫度沖泡。' },
    { id: 'tw-semiconductor', title: '台灣半導體產業', topic: 'tech',
      text: '台灣半導體產業在全球供應鏈佔重要地位。晶圓製造、封裝與測試形成完整產業聚落，晶片用於手機、電腦與人工智慧伺服器。半導體設計與製造需要大量工程師與精密設備，台灣出口許多積體電路產品。' },
    { id: 'tw-rail', title: '台灣鐵道旅行', topic: 'taiwan',
      text: '台灣鐵道旅行很方便，高鐵連接台北與高雄，台鐵環島路線經過海岸與山脈。火車站附近常有美食與老街，阿里山森林鐵路是著名景點。搭火車旅遊可以慢慢欣賞台灣風景，也比較環保。' },
    { id: 'tw-temples', title: '台灣廟宇與信仰', topic: 'taiwan',
      text: '台灣廟宇眾多，媽祖、土地公與月老是常見神明。春節與中秋節有慶典，廟會結合音樂、舞蹈與小吃。宗教信仰與社區生活密切相關，廟宇也是歷史建築與藝術寶庫。多元文化讓台灣信仰非常豐富。' },
    { id: 'tw-islands', title: '台灣離島', topic: 'taiwan',
      text: '澎湖、金門、馬祖、綠島與蘭嶼是台灣離島。澎湖有玄武岩與沙灘，蘭嶼有原住民文化與飛魚，綠島適合潛水看海洋生態。離島旅遊要注意船班與天氣，颱風季節常停航。島嶼生態脆弱，需要保護環境。' },
    { id: 'tw-food', title: '台灣美食', topic: 'taiwan',
      text: '台灣美食包括牛肉麵、滷肉飯、小籠包、鳳梨酥與芒果冰。珍珠奶茶從台中發源，現在風靡世界。台灣小吃融合閩南、客家與原住民文化，夜市與餐廳都能吃到。美食是台灣觀光的重要吸引力。' },
    { id: 'whisky-scotch', title: '蘇格蘭威士忌', topic: 'whisky',
      text: '蘇格蘭威士忌以單一麥芽聞名，蒸餾後在橡木桶熟成多年。雪莉桶帶來果香與巧克力風味，波本桶帶來香草與蜂蜜香氣。艾雷島威士忌有泥煤煙燻味。品飲威士忌要慢慢聞香氣，感受口感與餘韻。未滿十八歲禁止飲酒。' },
    { id: 'whisky-taiwan', title: '台灣威士忌', topic: 'whisky',
      text: '台灣威士忌近年在國際比賽表現優秀，亞熱帶氣候讓橡木桶熟成速度快，果香濃郁。酒廠使用台灣水源與進口麥芽，蒸餾器形狀影響口感。台灣單一麥芽威士忌帶有熱帶水果與蜂蜜香氣。未滿十八歲禁止飲酒。' },
    { id: 'whisky-cask', title: '橡木桶與熟成', topic: 'whisky',
      text: '威士忌熟成主要在橡木桶中進行，木桶給予香草、焦糖與香料風味。雪莉桶、波本桶與紅酒桶各有不同香氣。溫度與濕度影響熟成速度，蘇格蘭涼爽氣候熟成慢，台灣炎熱氣候熟成快。酒廠會調配不同木桶的威士忌。未滿十八歲禁止飲酒。' },
    { id: 'whisky-tasting', title: '威士忌品飲入門', topic: 'whisky',
      text: '品飲威士忌先看顏色，再聞香氣，最後小口品嚐口感與餘韻。加幾滴水可以打開香氣，冰塊會降低溫度與濃度。品飲筆記記錄果香、花香、煙燻與香料。理性飲酒，酒後不開車，未滿十八歲禁止飲酒。' },
    { id: 'whisky-japan', title: '日本威士忌', topic: 'whisky',
      text: '日本威士忌學習蘇格蘭工藝，強調細緻平衡與水源品質。水楢桶帶來檀香與香料香氣，日本單一麥芽在國際市場價格昂貴。調酒文化與高球酒讓威士忌更親近日常。未滿十八歲禁止飲酒。' },
    { id: 'tech-ai', title: '人工智慧發展', topic: 'tech',
      text: '人工智慧近年快速發展，深度學習與神經網路讓影像辨識、語音辨識與自然語言處理大幅進步。大型語言模型可以生成文本、寫程式與回答問題。人工智慧需要大量資料與運算資源，也帶來倫理與就業挑戰。' },
    { id: 'tech-nlp', title: '自然語言處理', topic: 'tech',
      text: '自然語言處理研究電腦如何理解人類語言，分詞、詞向量、情感分析與機器翻譯都是重要任務。Transformer 架構與注意力機制改變語言模型，聊天機器人可以進行對話。中文分詞需要詞典與統計模型，英文需要詞幹提取。' },
    { id: 'tech-chip', title: '晶片與電腦', topic: 'tech',
      text: '晶片是電腦與手機的核心，中央處理器執行程式，圖形處理器加速人工智慧運算。半導體製程越來越精密，電晶體數量持續增加。晶片設計、製造與封裝形成全球供應鏈，台灣在晶圓製造領先。' },
    { id: 'tech-internet', title: '網際網路', topic: 'tech',
      text: '網際網路連接全世界電腦，網站、搜尋引擎與社群媒體改變生活。瀏覽器透過網路取得資料，雲端伺服器提供儲存與運算。網路安全與隱私越來越重要，密碼與加密保護個人資料。' },
    { id: 'tech-programming', title: '程式設計入門', topic: 'tech',
      text: '程式設計是把問題拆解成步驟，用演算法與資料結構解決。學習程式要練習迴圈、條件、函數與物件。軟體工程重視測試、版本控制與團隊合作。寫程式可以做網站、遊戲與人工智慧應用。' },
    { id: 'tech-robot', title: '機器人', topic: 'tech',
      text: '機器人結合機械、電子與人工智慧，可以在工廠組裝產品，在醫院協助手術，在家庭打掃。感測器讓機器人感知環境，演算法規劃路徑。機器人發展也引發工作與倫理討論。' },
    { id: 'sci-astronomy', title: '天文與宇宙', topic: 'science',
      text: '天文學研究星星、行星與銀河，望遠鏡觀測遙遠宇宙。太陽是恆星，地球繞太陽運行，月亮繞地球運行。黑洞重力極強，連光都無法逃離。宇宙正在膨脹，科學家研究暗物質與暗能量。' },
    { id: 'sci-physics', title: '物理學基礎', topic: 'science',
      text: '物理學研究能量、力與運動，牛頓定律描述重力與加速度，相對論改變時間與空間概念。量子物理研究原子與粒子，行為充滿機率。物理是工程與科技的基礎，從橋梁到晶片都需要物理。' },
    { id: 'sci-biology', title: '生物與演化', topic: 'science',
      text: '生物學研究細胞、基因與物種，演化論解釋物種如何適應環境。DNA 儲存遺傳資訊，基因突變產生多樣性。生態系統中物種互相依賴，保護森林與海洋就是保護生物多樣性。' },
    { id: 'sci-climate', title: '氣候與環境', topic: 'science',
      text: '氣候變遷讓地球溫度上升，颱風與暴雨更強，海平面上升威脅島嶼。減少碳排放、發展再生能源與保護森林可以減緩暖化。台灣面臨颱風、地震與缺水挑戰，需要環境教育與防災準備。' },
    { id: 'sci-chemistry', title: '化學入門', topic: 'science',
      text: '化學研究原子、分子與反應，元素週期表整理所有元素。酸鹼反應、氧化還原是常見化學變化。化學應用在藥物、材料、食品與能源，實驗安全非常重要。' },
    { id: 'sci-ocean', title: '海洋科學', topic: 'science',
      text: '海洋覆蓋地球大部分面積，洋流影響氣候，珊瑚礁是許多物種的家。台灣四面環海，漁業與海洋觀光重要。塑膠污染威脅海洋生態，減少塑膠使用保護海洋。潛水可以觀察魚群與珊瑚。' },
    { id: 'en-taiwan-travel', title: 'Traveling in Taiwan', topic: 'taiwan',
      text: 'Taiwan is a beautiful island with mountains, night markets and friendly people. Visitors enjoy bubble tea, beef noodles and hot springs. Taipei has museums and temples, while the east coast offers ocean views and hiking trails. Taiwan travel is convenient by train and metro.' },
    { id: 'en-whisky', title: 'Whisky basics', topic: 'whisky',
      text: 'Whisky is distilled from grain and aged in oak casks. Scotch single malt whisky often shows fruit, honey and smoke flavors. Sherry casks add dried fruit and chocolate notes, while bourbon casks add vanilla. Please drink responsibly. Alcohol is forbidden for people under eighteen.' },
    { id: 'en-machine-learning', title: 'Machine learning basics', topic: 'tech',
      text: 'Machine learning lets computers learn patterns from data. Neural networks and deep learning power image recognition, speech recognition and language models. Training a model needs data, features and optimization. Evaluation with test data prevents overfitting.' },
    { id: 'en-space', title: 'Space exploration', topic: 'science',
      text: 'Space exploration sends telescopes and spacecraft to study planets, stars and galaxies. The Moon and Mars are targets for human missions. Rockets need physics, engineering and careful planning. Astronomy helps us understand the universe and Earth.' },
    { id: 'tw-coffee', title: '台灣咖啡', topic: 'taiwan',
      text: '台灣咖啡產區在阿里山與南投，咖啡豆帶有果香與花香。咖啡館文化在台北很流行，手沖咖啡講究水溫與研磨。咖啡與茶都是台灣人喜歡的飲料，咖啡農努力提升品質參加國際比賽。' },
    { id: 'tw-sports', title: '台灣運動', topic: 'taiwan',
      text: '棒球是台灣熱門運動，職棒比賽吸引許多球迷。跑步、登山、游泳與自行車也很流行，環島自行車是許多人的夢想。運動有益健康，規律運動可以減少壓力，增進幸福感。' },
    { id: 'tw-education', title: '台灣教育', topic: 'taiwan',
      text: '台灣教育重視考試與升學，大學眾多，學生學習中文、英文、數學與科學。近年教育強調多元學習、程式設計與國際交流。圖書館與網路讓學習資源更豐富，終身學習越來越重要。' },
    { id: 'tech-data', title: '大數據與統計', topic: 'tech',
      text: '大數據分析從大量資料找出模式，統計、機率與機器學習是核心工具。資料視覺化幫助理解趨勢，資料庫儲存與查詢資料。隱私保護與資料品質是大數據應用的重要課題。' },
    { id: 'sci-earthquake', title: '地震科學', topic: 'science',
      text: '台灣位於板塊交界，地震頻繁。地震儀測量震波，科學家研究斷層與板塊運動預測風險。建築耐震設計與防災演練可以減少地震災害。地震來時要趴下、掩護、穩住。' },
    { id: 'tw-music', title: '台灣音樂', topic: 'taiwan',
      text: '台灣音樂融合原住民、客家、閩南與流行文化，歌手與樂團在亞洲有影響力。音樂節與演唱會吸引年輕人，夜市與街頭也有表演。音樂是情感表達與文化認同的重要方式。' },
    { id: 'tech-game', title: '遊戲設計', topic: 'tech',
      text: '遊戲設計結合程式、藝術、音樂與故事，遊戲引擎處理圖形、物理與音效。玩家體驗與關卡設計決定遊戲好不好玩。台灣遊戲產業發展獨立遊戲與手機遊戲，電競也越來越熱門。' }
  ];

  /* ---- 情感詞典：權重正負，含強度 ---- */
  var SENTIMENT_ZH = {
    '喜歡': 2, '愛': 2.5, '棒': 2, '讚': 2, '好': 1.2, '好吃': 2, '好喝': 2, '好玩': 2,
    '開心': 2, '快樂': 2, '幸福': 2.5, '美麗': 2, '漂亮': 2, '精彩': 2.2, '優秀': 2.2,
    '完美': 2.5, '有趣': 1.8, '推薦': 1.8, '值得': 1.5, '划算': 1.5, '舒服': 1.8, '方便': 1.2,
    '聰明': 1.8, '善良': 1.8, '熱情': 1.5, '成功': 2, '進步': 1.5, '感謝': 1.8, '謝謝': 1.5,
    '歡迎': 1.2, '恭喜': 1.8, '驚喜': 1.8, '興奮': 1.8, '滿意': 2, '感動': 2, '溫暖': 1.8,
    '新鮮': 1.2, '便宜': 1, '快速': 1, '安全': 1.2, '健康': 1.2, '香': 1, '甜': 1,
    '不錯': 1.5, '超值': 2, '必吃': 2, '必去': 2, '人氣': 1, '熱門': 1, '好用': 1.8,
    '討厭': -2, '恨': -2.5, '糟糕': -2.2, '可怕': -2, '難過': -2, '生氣': -2, '害怕': -1.8,
    '無聊': -1.8, '難吃': -2.2, '難喝': -2, '貴': -1, '昂貴': -1.2, '慢': -1, '麻煩': -1.5,
    '失敗': -2, '痛苦': -2.5, '疲倦': -1.2, '累': -1, '髒': -1.8, '吵': -1.5, '臭': -1.8,
    '失望': -2, '後悔': -2, '擔心': -1.5, '壓力': -1.2, '危險': -1.8, '壞': -1.8, '差': -1.5,
    '爛': -2.2, '垃圾': -2.5, '騙': -2, '吵鬧': -1.5, '擁擠': -1, '排隊': -0.5, '等很久': -1.5,
    '不好': -1.8, '不喜歡': -2, '不滿意': -2, '不推薦': -2, '不值得': -1.8, '不好吃': -2.2
  };
  var SENTIMENT_EN = {
    love: 2.5, like: 1.5, great: 2.2, excellent: 2.5, amazing: 2.5, wonderful: 2.4,
    fantastic: 2.4, good: 1.5, nice: 1.5, happy: 2, beautiful: 2, delicious: 2.2,
    tasty: 2, fun: 1.8, enjoy: 1.8, best: 2.2, perfect: 2.5, awesome: 2.4,
    brilliant: 2.2, friendly: 1.8, helpful: 1.8, fast: 1, cheap: 0.8, comfortable: 1.8,
    recommend: 1.8, glad: 1.8, pleased: 1.8, satisfied: 2, impressive: 2, lovely: 2,
    hate: -2.5, dislike: -1.8, terrible: -2.5, awful: -2.5, horrible: -2.5, bad: -1.8,
    poor: -1.5, sad: -2, angry: -2, boring: -1.8, worst: -2.5, ugly: -1.8,
    expensive: -1, slow: -1.2, dirty: -1.8, noisy: -1.5, disappointing: -2.2,
    disappointed: -2.2, useless: -2.2, broken: -2, fail: -2, failure: -2, pain: -2,
    afraid: -1.8, worried: -1.5, tired: -1.2, rude: -2, stupid: -2.2, disgusting: -2.5
  };
  var NEGATORS_ZH = ['不', '沒', '沒有', '別', '非', '未', '勿', '莫', '毫不', '並不', '不太'];
  var NEGATORS_EN = { not: true, no: true, never: true, neither: true, nor: true, cannot: true,
    "can't": true, "don't": true, "doesn't": true, "didn't": true, "isn't": true, "aren't": true, "won't": true };
  var INTENSIFIERS_ZH = { '非常': 1.8, '超級': 2, '極其': 2, '十分': 1.6, '很': 1.4, '真': 1.4,
    '太': 1.5, '超': 1.8, '有點': 0.6, '稍微': 0.6, '比較': 0.8, '相當': 1.4, '特別': 1.6 };
  var INTENSIFIERS_EN = { very: 1.6, really: 1.5, extremely: 2, super: 1.8, so: 1.4,
    quite: 1.2, slightly: 0.6, somewhat: 0.7, absolutely: 1.9, totally: 1.7 };

  /* ---- Naive Bayes 標註樣本（情感/主題混合教學集） ---- */
  var LABELED_SAMPLES = [
    { text: '這家夜市小吃超好吃 我非常喜歡', label: 'positive' },
    { text: '珍珠奶茶好喝又便宜 推薦大家', label: 'positive' },
    { text: '阿里山日出太美麗了 非常精彩', label: 'positive' },
    { text: '這支威士忌香氣完美 口感優秀', label: 'positive' },
    { text: '服務熱情又方便 讓人開心', label: 'positive' },
    { text: '電影精彩有趣 演員表現優秀', label: 'positive' },
    { text: '新手機快速好用 我很滿意', label: 'positive' },
    { text: '高山茶香甜舒服 值得推薦', label: 'positive' },
    { text: '這次旅行快樂又幸福 景色漂亮', label: 'positive' },
    { text: '牛肉麵好吃 湯頭香濃 超讚', label: 'positive' },
    { text: '老師認真善良 課程有趣', label: 'positive' },
    { text: '飯店舒服乾淨 價格划算', label: 'positive' },
    { text: '音樂好聽 演唱會精彩興奮', label: 'positive' },
    { text: '產品品質優秀 非常滿意推薦', label: 'positive' },
    { text: 'I love this delicious food it is amazing', label: 'positive' },
    { text: 'great service friendly staff wonderful experience', label: 'positive' },
    { text: 'this movie is fantastic and fun', label: 'positive' },
    { text: 'beautiful mountain happy travel excellent', label: 'positive' },
    { text: 'best whisky smooth tasty perfect', label: 'positive' },
    { text: 'good price fast delivery I recommend it', label: 'positive' },
    { text: '這家餐廳難吃又昂貴 我很失望', label: 'negative' },
    { text: '服務糟糕 排隊等很久 很生氣', label: 'negative' },
    { text: '電影無聊又難看 非常失望', label: 'negative' },
    { text: '手機很慢又容易壞 品質差', label: 'negative' },
    { text: '飯店髒又吵 睡眠痛苦', label: 'negative' },
    { text: '這支酒難喝又貴 不推薦', label: 'negative' },
    { text: '天氣可怕 颱風讓人害怕', label: 'negative' },
    { text: '產品爛又麻煩 我討厭', label: 'negative' },
    { text: '課程無聊 老師讓人疲倦', label: 'negative' },
    { text: '價格昂貴 品質糟糕 不值得', label: 'negative' },
    { text: '交通擁擠又慢 讓人難過', label: 'negative' },
    { text: '食物臭又髒 非常可怕', label: 'negative' },
    { text: '考試失敗 心情難過壓力大', label: 'negative' },
    { text: '店員態度差 服務慢又麻煩', label: 'negative' },
    { text: 'I hate this terrible food awful', label: 'negative' },
    { text: 'bad service rude staff disappointing experience', label: 'negative' },
    { text: 'this movie is boring and horrible', label: 'negative' },
    { text: 'expensive slow broken product worst', label: 'negative' },
    { text: 'dirty noisy hotel sad and tired', label: 'negative' },
    { text: 'poor quality useless I dislike it', label: 'negative' },
    { text: '今天台北天氣晴朗 溫度二十八度', label: 'neutral' },
    { text: '火車下午三點從台北出發', label: 'neutral' },
    { text: '這本書有三百頁 分成十章', label: 'neutral' },
    { text: '會議在明天早上九點舉行', label: 'neutral' },
    { text: '台灣人口約二千三百萬', label: 'neutral' },
    { text: '玉山海拔三千九百五十二公尺', label: 'neutral' },
    { text: '電腦有十六GB記憶體', label: 'neutral' },
    { text: '這條道路長度五公里', label: 'neutral' },
    { text: '商店早上八點開門 晚上十點關門', label: 'neutral' },
    { text: '課程每週二和週四上課', label: 'neutral' },
    { text: 'the train leaves at three in the afternoon', label: 'neutral' },
    { text: 'this book has three hundred pages', label: 'neutral' },
    { text: 'the meeting is scheduled tomorrow morning', label: 'neutral' },
    { text: 'taipei is the capital city of taiwan', label: 'neutral' },
    { text: 'water boils at one hundred degrees', label: 'neutral' },
    { text: 'the store opens at eight every day', label: 'neutral' },
    { text: '飯店乾淨舒服 服務熱情 價格便宜 非常推薦', label: 'positive' },
    { text: '餐廳食物美味 服務友善 價格划算', label: 'positive' },
    { text: '這家店服務好 品質優秀 價格合理推薦', label: 'positive' },
    { text: '高山茶香甜好喝 值得購買推薦', label: 'positive' },
    { text: '手機快速好用 螢幕漂亮 電池耐用滿意', label: 'positive' },
    { text: '景色美麗 旅行開心 飯店舒服', label: 'positive' },
    { text: 'great food friendly service wonderful price recommend', label: 'positive' },
    { text: 'excellent quality fast delivery happy customer', label: 'positive' },
    { text: 'beautiful hotel comfortable room delicious breakfast', label: 'positive' },
    { text: 'amazing movie fun story great acting', label: 'positive' },
    { text: 'good product nice design I love it', label: 'positive' },
    { text: '飯店髒亂 服務糟糕 價格昂貴 不推薦', label: 'negative' },
    { text: '餐廳食物難吃 服務差 價格貴失望', label: 'negative' },
    { text: '這家店品質差 服務慢 價格不合理', label: 'negative' },
    { text: '手機慢又壞 螢幕差 電池不耐用失望', label: 'negative' },
    { text: '旅行不開心 飯店吵鬧 景色普通', label: 'negative' },
    { text: 'terrible food rude service awful price', label: 'negative' },
    { text: 'poor quality slow delivery angry customer', label: 'negative' },
    { text: 'dirty hotel noisy room horrible breakfast', label: 'negative' },
    { text: 'boring movie bad story terrible acting', label: 'negative' },
    { text: 'bad product ugly design I hate it', label: 'negative' },
    { text: '圖書館週一到週五開放 週日休息', label: 'neutral' },
    { text: '這條河長度約一百公里 流經三個縣市', label: 'neutral' },
    { text: '公司成立於二零零五年 總部在台北', label: 'neutral' },
    { text: 'the library opens monday to friday', label: 'neutral' },
    { text: 'the river is one hundred kilometers long', label: 'neutral' },
    { text: 'the company was founded in two thousand five', label: 'neutral' }
  ];

  /* ---- POS 詞典（輕量）與 NER 詞典 ---- */
  var POS_ZH = {
    '我': '代名詞', '你': '代名詞', '他': '代名詞', '她': '代名詞', '我們': '代名詞', '你們': '代名詞', '他們': '代名詞',
    '喜歡': '動詞', '討厭': '動詞', '去': '動詞', '來': '動詞', '吃': '動詞', '喝': '動詞', '看': '動詞', '聽': '動詞',
    '學習': '動詞', '工作': '動詞', '旅遊': '動詞', '登山': '動詞', '跑步': '動詞', '游泳': '動詞', '是': '動詞',
    '有': '動詞', '在': '介詞', '從': '介詞', '到': '介詞', '對': '介詞', '為': '介詞', '與': '介詞',
    '和': '連接詞', '但': '連接詞', '因為': '連接詞', '所以': '連接詞', '如果': '連接詞', '而且': '連接詞',
    '很': '副詞', '非常': '副詞', '十分': '副詞', '已經': '副詞', '正在': '副詞', '常常': '副詞', '總是': '副詞',
    '美麗': '形容詞', '漂亮': '形容詞', '好吃': '形容詞', '好喝': '形容詞', '有趣': '形容詞', '無聊': '形容詞',
    '開心': '形容詞', '快樂': '形容詞', '難過': '形容詞', '精彩': '形容詞', '優秀': '形容詞', '便宜': '形容詞',
    '台灣': '專有名詞', '台北': '專有名詞', '玉山': '專有名詞', '阿里山': '專有名詞', '威士忌': '名詞',
    '夜市': '名詞', '美食': '名詞', '電腦': '名詞', '手機': '名詞', '學校': '名詞', '學生': '名詞',
    '老師': '名詞', '朋友': '名詞', '家人': '名詞', '天氣': '名詞', '音樂': '名詞', '電影': '名詞',
    '的': '助詞', '了': '助詞', '嗎': '助詞', '呢': '助詞', '吧': '助詞', '啊': '助詞',
    '一個': '量詞', '一些': '量詞', '很多': '量詞', '今天': '時間詞', '明天': '時間詞', '昨天': '時間詞'
  };
  var PLACES_ZH = ['台灣', '台北', '台中', '台南', '高雄', '新竹', '基隆', '嘉義', '宜蘭', '花蓮',
    '台東', '南投', '彰化', '雲林', '屏東', '桃園', '苗栗', '澎湖', '金門', '馬祖', '綠島', '蘭嶼',
    '阿里山', '玉山', '日月潭', '太魯閣', '墾丁', '九份', '淡水', '蘇格蘭', '愛爾蘭', '日本', '美國',
    '英國', '法國', '德國', '韓國', '中國', '香港', '新加坡', '泰國', '越南'];
  var PERSONS_ZH = ['小明', '小華', '小美', '阿哲', '阿珍', '志明', '春嬌', '大雄', '靜香', '胖虎',
    '李白', '杜甫', '蘇軾', '孔子', '孟子', '莊子', '老子', '牛頓', '愛因斯坦', '達爾文', '居禮夫人'];
  var IRREGULAR_LEMMA = {
    am: 'be', is: 'be', are: 'be', was: 'be', were: 'be', been: 'be', being: 'be',
    has: 'have', had: 'have', does: 'do', did: 'do', done: 'do', goes: 'go', went: 'go', gone: 'go',
    children: 'child', men: 'man', women: 'woman', people: 'person', feet: 'foot', teeth: 'tooth',
    mice: 'mouse', geese: 'goose', better: 'good', best: 'good', worse: 'bad', worst: 'bad',
    ran: 'run', ate: 'eat', eaten: 'eat', saw: 'see', seen: 'see', took: 'take', taken: 'take',
    gave: 'give', given: 'give', wrote: 'write', written: 'write', spoke: 'speak', spoken: 'speak',
    bought: 'buy', brought: 'bring', thought: 'think', taught: 'teach', caught: 'catch',
    lives: 'life', wives: 'wife', leaves: 'leaf', wolves: 'wolf', knives: 'knife',
    data: 'datum', criteria: 'criterion', phenomena: 'phenomenon', analyses: 'analysis'
  };
  var SYNONYMS = {
    '喜歡': ['喜愛', '愛好', '偏愛'], '好吃': ['美味', '可口', '香濃'], '美麗': ['漂亮', '秀麗', '迷人'],
    '快速': ['迅速', '飛快', '快捷'], '便宜': ['划算', '實惠', '低價'], '昂貴': ['高價', '奢華'],
    '開心': ['快樂', '愉快', '歡喜'], '難過': ['悲傷', '傷心', '憂愁'], '電腦': ['計算機', 'PC'],
    '手機': ['智慧型手機', '行動電話'], '旅遊': ['旅行', '遊玩', '觀光'], '美食': ['小吃', '佳餚'],
    good: ['great', 'nice', 'fine'], fast: ['quick', 'rapid', 'swift'], happy: ['glad', 'joyful'],
    big: ['large', 'huge'], small: ['tiny', 'little'], smart: ['clever', 'bright']
  };
  var ZH_EN_DICT = {
    '台灣': 'Taiwan', '台北': 'Taipei', '夜市': 'night market', '珍珠奶茶': 'bubble tea',
    '威士忌': 'whisky', '電腦': 'computer', '手機': 'phone', '人工智慧': 'artificial intelligence',
    '學習': 'learn', '喜歡': 'like', '謝謝': 'thank you', '你好': 'hello', '再見': 'goodbye',
    '美食': 'food', '旅遊': 'travel', '天氣': 'weather', '音樂': 'music', '電影': 'movie',
    '學校': 'school', '朋友': 'friend', '快樂': 'happy', '美麗': 'beautiful', '好吃': 'delicious'
  };

  /* ============================================================
   * 2. 分詞器：英文 / 中文字元 n-gram / 字典最大匹配 / 混合
   * ============================================================ */

  // 英文分詞：單字、數字、標點分開；保留縮寫內的撇號
  function tokenizeEnglish(text, opts) {
    opts = opts || {};
    var s = String(text == null ? '' : text);
    if (opts.lowercase !== false) s = s.toLowerCase();
    var re = /[a-zA-ZÀ-ÿ]+(?:'[a-zA-Z]+)?|\d+(?:\.\d+)?|[^\s\w]/g;
    var out = s.match(re) || [];
    if (opts.keepPunct === false) {
      out = out.filter(function (t) { return /[\wÀ-ÿ]/.test(t); });
    }
    return out;
  }

  // 中文字元級 token（忽略空白與標點可選）
  function tokenizeZhChars(text, opts) {
    opts = opts || {};
    var out = [], s = String(text || '');
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (/\s/.test(ch)) continue;
      if (opts.keepPunct === false && /[，。！？、；：「」『』（）,.!?;:]/.test(ch)) continue;
      out.push(ch);
    }
    return out;
  }

  // 字元 n-gram（中文常用 bigram 特徵）
  function charNgrams(text, n) {
    n = n || 2;
    var chars = tokenizeZhChars(text, { keepPunct: false })
      .filter(function (c) { return isCJK(c) || isLatin(c) || isDigitCh(c); });
    var out = [];
    for (var i = 0; i + n <= chars.length; i++) {
      out.push(chars.slice(i, i + n).join(''));
    }
    return out;
  }

  function wordNgrams(tokens, n) {
    n = n || 2;
    var out = [];
    for (var i = 0; i + n <= tokens.length; i++) {
      out.push(tokens.slice(i, i + n).join(' '));
    }
    return out;
  }

  // 前向最大匹配：字典中最長詞優先，查不到退回單字
  function segmentZhForward(text, dictSet, maxLen) {
    dictSet = dictSet || ZH_DICT_SET;
    maxLen = maxLen || ZH_MAX_LEN;
    var s = String(text || ''), out = [], i = 0;
    while (i < s.length) {
      var ch = s[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (!isCJK(ch)) {
        // 英數連續片段整段取走
        var m = /^[A-Za-z0-9]+(?:[.'-][A-Za-z0-9]+)*/.exec(s.slice(i));
        if (m) { out.push(m[0]); i += m[0].length; continue; }
        out.push(ch); i++; continue;
      }
      var found = null;
      var upper = Math.min(maxLen, s.length - i);
      for (var len = upper; len >= 2; len--) {
        var cand = s.substr(i, len);
        if (dictSet[cand]) { found = cand; break; }
      }
      if (found) { out.push(found); i += found.length; }
      else { out.push(ch); i++; }
    }
    return out;
  }

  // 後向最大匹配（由右至左），與前向結果可互相校驗
  function segmentZhBackward(text, dictSet, maxLen) {
    dictSet = dictSet || ZH_DICT_SET;
    maxLen = maxLen || ZH_MAX_LEN;
    var s = String(text || '').replace(/\s+/g, ''), out = [], i = s.length;
    while (i > 0) {
      var ch = s[i - 1];
      if (!isCJK(ch)) {
        var j = i;
        while (j > 0 && /[A-Za-z0-9]/.test(s[j - 1])) j--;
        if (j < i) { out.unshift(s.slice(j, i)); i = j; continue; }
        out.unshift(ch); i--; continue;
      }
      var found = null;
      var upper = Math.min(maxLen, i);
      for (var len = upper; len >= 2; len--) {
        var cand = s.substr(i - len, len);
        if (dictSet[cand]) { found = cand; break; }
      }
      if (found) { out.unshift(found); i -= found.length; }
      else { out.unshift(ch); i--; }
    }
    return out;
  }

  // 雙向最大匹配：選 token 數少者；同數選單字 token 少者
  function segmentZh(text, opts) {
    opts = opts || {};
    var dictSet = ZH_DICT_SET, maxLen = ZH_MAX_LEN;
    if (opts.extraDict && opts.extraDict.length) {
      dictSet = {};
      for (var k in ZH_DICT_SET) dictSet[k] = true;
      opts.extraDict.forEach(function (w) {
        dictSet[w] = true;
        if (w.length > maxLen) maxLen = w.length;
      });
    }
    var fwd = segmentZhForward(text, dictSet, maxLen);
    var bwd = segmentZhBackward(text, dictSet, maxLen);
    function singleCount(toks) {
      return toks.filter(function (t) { return t.length === 1 && isCJK(t); }).length;
    }
    var chosen;
    if (fwd.length !== bwd.length) chosen = fwd.length < bwd.length ? fwd : bwd;
    else chosen = singleCount(fwd) <= singleCount(bwd) ? fwd : bwd;
    if (opts.keepPunct === false) {
      chosen = chosen.filter(function (t) { return !/^[，。！？、；：「」『』（）,.!?;:]$/.test(t); });
    }
    return chosen;
  }

  // 通用分詞：依語言自動選擇；opts: {lowercase, removeStopwords, keepPunct}
  function tokenize(text, opts) {
    opts = opts || {};
    var s = String(text == null ? '' : text);
    var hasCJK = countWhere(s, isCJK) > 0;
    var toks;
    if (hasCJK) {
      toks = segmentZh(s, { keepPunct: opts.keepPunct });
      if (opts.lowercase !== false) {
        toks = toks.map(function (t) { return /^[A-Za-z]/.test(t) ? t.toLowerCase() : t; });
      }
    } else {
      toks = tokenizeEnglish(s, opts);
    }
    if (opts.keepPunct === false) {
      toks = toks.filter(function (t) { return /[\wÀ-ÿ\u4e00-\u9fff]/.test(t); });
    }
    if (opts.removeStopwords) toks = removeStopwords(toks);
    if (opts.stem) {
      toks = toks.map(function (t) { return /^[a-z]+$/.test(t) ? stem(t) : t; });
    }
    return toks;
  }

  // 句子切分（中英標點）
  function splitSentences(text) {
    var s = String(text || '').trim();
    if (!s) return [];
    var parts = s.match(/[^。！？.!?；;\n]+[。！？.!?；;]?/g) || [];
    return parts.map(function (p) { return p.trim(); }).filter(function (p) { return p.length > 0; });
  }

  function splitParagraphs(text) {
    return String(text || '').split(/\n\s*\n/).map(function (p) { return p.trim(); })
      .filter(function (p) { return p.length > 0; });
  }

  /* ============================================================
   * 3. 英文詞幹提取（Porter-lite）與詞形還原（lemmatize-lite）
   * ============================================================ */

  function isConsonant(word, i) {
    var ch = word[i];
    if ('aeiou'.indexOf(ch) >= 0) return false;
    if (ch === 'y') return i === 0 || !isConsonant(word, i - 1);
    return true;
  }

  // Porter 的 measure m：[C](VC)^m[V]
  function porterMeasure(word) {
    var n = 0, i = 0, len = word.length;
    while (i < len && isConsonant(word, i)) i++;
    while (i < len) {
      while (i < len && !isConsonant(word, i)) i++;
      if (i >= len) break;
      n++;
      while (i < len && isConsonant(word, i)) i++;
    }
    return n;
  }

  function hasVowel(word) {
    for (var i = 0; i < word.length; i++) if (!isConsonant(word, i)) return true;
    return false;
  }

  function endsDoubleConsonant(word) {
    var n = word.length;
    return n >= 2 && word[n - 1] === word[n - 2] && isConsonant(word, n - 1);
  }

  function endsCVC(word) {
    var n = word.length;
    if (n < 3) return false;
    return isConsonant(word, n - 3) && !isConsonant(word, n - 2) &&
      isConsonant(word, n - 1) && 'wxy'.indexOf(word[n - 1]) < 0;
  }

  // Porter-lite：實作經典 Porter 主要步驟（1a/1b/1c/2/3/4/5 的精簡版）
  function stem(word) {
    var w = String(word || '').toLowerCase();
    if (w.length <= 2) return w;
    // Step 1a：複數
    if (/sses$/.test(w)) w = w.slice(0, -2);
    else if (/ies$/.test(w)) w = w.slice(0, -2);
    else if (/ss$/.test(w)) { /* 不變 */ }
    else if (/s$/.test(w)) w = w.slice(0, -1);
    // Step 1b：-eed / -ed / -ing
    var flag = false;
    if (/eed$/.test(w)) {
      if (porterMeasure(w.slice(0, -3)) > 0) w = w.slice(0, -1);
    } else if (/ed$/.test(w) && hasVowel(w.slice(0, -2))) {
      w = w.slice(0, -2); flag = true;
    } else if (/ing$/.test(w) && hasVowel(w.slice(0, -3))) {
      w = w.slice(0, -3); flag = true;
    }
    if (flag) {
      if (/(at|bl|iz)$/.test(w)) w += 'e';
      else if (endsDoubleConsonant(w) && 'lsz'.indexOf(w[w.length - 1]) < 0) w = w.slice(0, -1);
      else if (porterMeasure(w) === 1 && endsCVC(w)) w += 'e';
    }
    // Step 1c：-y -> -i
    if (/y$/.test(w) && hasVowel(w.slice(0, -1))) w = w.slice(0, -1) + 'i';
    // Step 2：常見後綴替換（m>0）
    var step2 = [
      ['ational', 'ate'], ['tional', 'tion'], ['enci', 'ence'], ['anci', 'ance'],
      ['izer', 'ize'], ['bli', 'ble'], ['alli', 'al'], ['entli', 'ent'], ['eli', 'e'],
      ['ousli', 'ous'], ['ization', 'ize'], ['ation', 'ate'], ['ator', 'ate'],
      ['alism', 'al'], ['iveness', 'ive'], ['fulness', 'ful'], ['ousness', 'ous'],
      ['aliti', 'al'], ['iviti', 'ive'], ['biliti', 'ble'], ['logi', 'log']
    ];
    for (var i = 0; i < step2.length; i++) {
      var suf = step2[i][0];
      if (w.length > suf.length && w.slice(-suf.length) === suf) {
        var base = w.slice(0, -suf.length);
        if (porterMeasure(base) > 0) w = base + step2[i][1];
        break;
      }
    }
    // Step 3（m>0）
    var step3 = [['icate', 'ic'], ['ative', ''], ['alize', 'al'], ['iciti', 'ic'],
      ['ical', 'ic'], ['ful', ''], ['ness', '']];
    for (var j = 0; j < step3.length; j++) {
      var s3 = step3[j][0];
      if (w.length > s3.length && w.slice(-s3.length) === s3) {
        var b3 = w.slice(0, -s3.length);
        if (porterMeasure(b3) > 0) w = b3 + step3[j][1];
        break;
      }
    }
    // Step 4（m>1 刪除後綴）
    var step4 = ['al', 'ance', 'ence', 'er', 'ic', 'able', 'ible', 'ant', 'ement',
      'ment', 'ent', 'ion', 'ism', 'ate', 'iti', 'ous', 'ive', 'ize'];
    for (var k = 0; k < step4.length; k++) {
      var s4 = step4[k];
      if (w.length > s4.length && w.slice(-s4.length) === s4) {
        var b4 = w.slice(0, -s4.length);
        if (s4 === 'ion' && !/[st]$/.test(b4)) continue;
        if (porterMeasure(b4) > 1) w = b4;
        break;
      }
    }
    // Step 5a：刪尾 e
    if (/e$/.test(w)) {
      var b5 = w.slice(0, -1);
      var m5 = porterMeasure(b5);
      if (m5 > 1 || (m5 === 1 && !endsCVC(b5))) w = b5;
    }
    // Step 5b：-ll -> -l（m>1）
    if (porterMeasure(w) > 1 && endsDoubleConsonant(w) && /l$/.test(w)) w = w.slice(0, -1);
    return w;
  }

  function lemmatize(word) {
    var w = String(word || '').toLowerCase();
    if (IRREGULAR_LEMMA[w]) return IRREGULAR_LEMMA[w];
    if (/ies$/.test(w) && w.length > 4) return w.slice(0, -3) + 'y';
    if (/(ses|xes|zes|ches|shes)$/.test(w)) return w.slice(0, -2);
    if (/ing$/.test(w) && w.length > 5) {
      var base = w.slice(0, -3);
      if (endsDoubleConsonant(base)) base = base.slice(0, -1);
      return base;
    }
    if (/ed$/.test(w) && w.length > 4) {
      var b = w.slice(0, -2);
      if (endsDoubleConsonant(b)) b = b.slice(0, -1);
      return b;
    }
    if (/est$/.test(w) && w.length > 5) return w.slice(0, -3);
    if (/er$/.test(w) && w.length > 4 && !/(water|paper|computer|teacher|river)$/.test(w)) {
      return w.slice(0, -2);
    }
    if (/s$/.test(w) && !/ss$/.test(w) && w.length > 3) return w.slice(0, -1);
    return w;
  }

  /* ============================================================
   * 4. BPE 分詞器：字元級訓練 merges，encode/decode 可往返
   * ============================================================ */

  function trainBPE(texts, numMerges, opts) {
    opts = opts || {};
    numMerges = numMerges == null ? 200 : numMerges;
    var corpus = (Array.isArray(texts) ? texts : [texts]).map(function (t) { return String(t); });
    // 每篇文件先拆成字元序列（空白以 ␣ 表示以便往返還原）
    var sequences = corpus.map(function (t) {
      return t.split('').map(function (c) { return c === ' ' ? '␣' : c; });
    });
    var vocabSet = {};
    sequences.forEach(function (seq) { seq.forEach(function (s) { vocabSet[s] = true; }); });
    var merges = [];       // [[a,b], ...] 依學習順序
    var mergeRank = {};    // 'a\u0001b' -> rank
    for (var step = 0; step < numMerges; step++) {
      var pairCounts = {};
      sequences.forEach(function (seq) {
        for (var i = 0; i + 1 < seq.length; i++) {
          var key = seq[i] + '\u0001' + seq[i + 1];
          pairCounts[key] = (pairCounts[key] || 0) + 1;
        }
      });
      var bestKey = null, bestCount = 0;
      for (var k in pairCounts) {
        if (pairCounts[k] > bestCount) { bestCount = pairCounts[k]; bestKey = k; }
      }
      if (!bestKey || bestCount < (opts.minCount || 2)) break;
      var parts = bestKey.split('\u0001');
      var merged = parts[0] + parts[1];
      merges.push([parts[0], parts[1]]);
      mergeRank[bestKey] = merges.length - 1;
      vocabSet[merged] = true;
      sequences = sequences.map(function (seq) {
        var out = [], i = 0;
        while (i < seq.length) {
          if (i + 1 < seq.length && seq[i] === parts[0] && seq[i + 1] === parts[1]) {
            out.push(merged); i += 2;
          } else { out.push(seq[i]); i++; }
        }
        return out;
      });
    }
    var vocab = Object.keys(vocabSet).sort();
    var tokenToId = {};
    vocab.forEach(function (t, idx) { tokenToId[t] = idx; });

    function encode(text) {
      var seq = String(text).split('').map(function (c) { return c === ' ' ? '␣' : c; });
      // 反覆套用 rank 最小的 merge
      while (seq.length > 1) {
        var bestRank = Infinity, bestPos = -1;
        for (var i = 0; i + 1 < seq.length; i++) {
          var rank = mergeRank[seq[i] + '\u0001' + seq[i + 1]];
          if (rank != null && rank < bestRank) { bestRank = rank; bestPos = i; }
        }
        if (bestPos < 0) break;
        seq.splice(bestPos, 2, seq[bestPos] + seq[bestPos + 1]);
      }
      return seq;
    }
    function decode(tokens) {
      return tokens.join('').replace(/␣/g, ' ');
    }
    function encodeIds(text) {
      return encode(text).map(function (t) {
        return tokenToId[t] == null ? -1 : tokenToId[t];
      });
    }
    function decodeIds(ids) {
      return decode(ids.map(function (id) { return vocab[id] || ''; }));
    }
    return {
      merges: merges, vocab: vocab, vocabSize: vocab.length,
      encode: encode, decode: decode, encodeIds: encodeIds, decodeIds: decodeIds,
      note: 'BPE 教學版：字元級 merge，空白以 ␣ 表示以便往返還原'
    };
  }

  // 以內建語料訓練的預設 BPE（懶載入快取）
  var _defaultBPE = null;
  function defaultBPE() {
    if (!_defaultBPE) {
      _defaultBPE = trainBPE(CORPUS.map(function (d) { return d.text; }), 300);
    }
    return _defaultBPE;
  }

  /* ============================================================
   * 5. TF-IDF 向量器 + 餘弦搜尋 + BM25 排名 + 布林搜尋
   * ============================================================ */

  function docTokens(doc, opts) {
    opts = opts || {};
    var text = typeof doc === 'string' ? doc : ((doc.title || '') + ' ' + (doc.text || ''));
    var toks = tokenize(text, { keepPunct: false });
    if (opts.removeStopwords !== false) toks = removeStopwords(toks);
    // 中文單字 token 若為停用字已移除；保留長度>=1 的實詞
    toks = toks.filter(function (t) { return t.length >= 1 && !/^\d+$/.test(t) || t.length >= 2; });
    if (opts.ngram === 2) {
      var grams = charNgrams(text, 2);
      toks = toks.concat(grams);
    }
    return toks;
  }

  // 建立 TF-IDF 模型：idf = log((1+N)/(1+df)) + 1（平滑）
  function createTfidf(docs, opts) {
    opts = opts || {};
    var tokenized = docs.map(function (d) { return docTokens(d, opts); });
    var df = {};
    tokenized.forEach(function (toks) {
      unique(toks).forEach(function (t) { df[t] = (df[t] || 0) + 1; });
    });
    var N = docs.length;
    var idf = {};
    for (var t in df) idf[t] = Math.log((1 + N) / (1 + df[t])) + 1;
    var vocab = Object.keys(df).sort();
    var vocabIndex = {};
    vocab.forEach(function (v, i) { vocabIndex[v] = i; });

    function vectorizeTokens(toks) {
      var tf = freqMap(toks), vec = {};
      for (var term in tf) {
        if (idf[term] == null) continue;
        var tfWeight = opts.sublinear ? (1 + Math.log(tf[term])) : tf[term];
        vec[term] = tfWeight * idf[term];
      }
      // L2 正規化
      var n = 0;
      for (var k in vec) n += vec[k] * vec[k];
      n = Math.sqrt(n);
      if (n > 0) for (var k2 in vec) vec[k2] /= n;
      return vec;
    }
    function vectorize(text) { return vectorizeTokens(docTokens(text, opts)); }
    function denseVector(text) {
      var sparse = vectorize(text);
      var dense = new Array(vocab.length).fill(0);
      for (var term in sparse) dense[vocabIndex[term]] = sparse[term];
      return dense;
    }
    var docVectors = tokenized.map(vectorizeTokens);

    function search(query, k) {
      k = k || 5;
      var qv = vectorize(query);
      var scored = docs.map(function (doc, i) {
        return {
          index: i,
          id: doc && doc.id ? doc.id : String(i),
          title: doc && doc.title ? doc.title : '',
          doc: doc,
          score: sparseCosine(qv, docVectors[i])
        };
      });
      return topK(scored.filter(function (s) { return s.score > 0; }), k);
    }
    return {
      vocab: vocab, idf: idf, df: df, docVectors: docVectors,
      tokenized: tokenized, vectorize: vectorize, denseVector: denseVector,
      search: search, docCount: N
    };
  }

  // BM25：k1 詞頻飽和、b 文件長度正規化
  function createBM25(docs, opts) {
    opts = opts || {};
    var k1 = opts.k1 == null ? 1.5 : opts.k1;
    var b = opts.b == null ? 0.75 : opts.b;
    var tokenized = docs.map(function (d) { return docTokens(d, opts); });
    var N = docs.length;
    var avgLen = mean(tokenized.map(function (t) { return t.length; })) || 1;
    var df = {};
    tokenized.forEach(function (toks) {
      unique(toks).forEach(function (t) { df[t] = (df[t] || 0) + 1; });
    });
    function idfBM25(term) {
      var n = df[term] || 0;
      return Math.log(1 + (N - n + 0.5) / (n + 0.5));
    }
    function scoreDoc(queryTokens, docIndex) {
      var toks = tokenized[docIndex];
      var tf = freqMap(toks);
      var len = toks.length || 1;
      var score = 0;
      unique(queryTokens).forEach(function (term) {
        var f = tf[term] || 0;
        if (!f) return;
        var denom = f + k1 * (1 - b + b * len / avgLen);
        score += idfBM25(term) * (f * (k1 + 1)) / denom;
      });
      return score;
    }
    function search(query, k) {
      k = k || 5;
      var qToks = docTokens(query, opts);
      var scored = docs.map(function (doc, i) {
        return {
          index: i, id: doc && doc.id ? doc.id : String(i),
          title: doc && doc.title ? doc.title : '', doc: doc,
          score: scoreDoc(qToks, i)
        };
      });
      return topK(scored.filter(function (s) { return s.score > 0; }), k);
    }
    return { search: search, scoreDoc: scoreDoc, idf: idfBM25, avgLen: avgLen, tokenized: tokenized };
  }

  // 搜尋引擎：可增刪文件，同時提供 TF-IDF / BM25 / 混合排名
  function createSearchEngine(initialDocs) {
    var docs = [];
    var tfidf = null, bm25 = null, dirty = true;
    function rebuild() {
      tfidf = createTfidf(docs);
      bm25 = createBM25(docs);
      dirty = false;
    }
    function addDoc(doc) {
      var d = typeof doc === 'string'
        ? { id: 'doc-' + docs.length, title: '', text: doc }
        : doc;
      docs.push(d); dirty = true;
      return d.id;
    }
    function addDocs(list) { return list.map(addDoc); }
    function removeDoc(id) {
      var before = docs.length;
      docs = docs.filter(function (d) { return d.id !== id; });
      if (docs.length !== before) dirty = true;
      return docs.length !== before;
    }
    function ensure() { if (dirty) rebuild(); }
    function search(query, k, method) {
      ensure();
      method = method || 'tfidf';
      if (method === 'bm25') return bm25.search(query, k);
      if (method === 'hybrid') {
        // 兩種分數各自正規化後平均
        var a = tfidf.search(query, docs.length);
        var bRes = bm25.search(query, docs.length);
        var map = {};
        var maxA = a.length ? a[0].score : 1;
        var maxB = bRes.length ? bRes[0].score : 1;
        a.forEach(function (r) { map[r.index] = { index: r.index, id: r.id, title: r.title, doc: r.doc, score: 0.5 * r.score / (maxA || 1) }; });
        bRes.forEach(function (r) {
          if (!map[r.index]) map[r.index] = { index: r.index, id: r.id, title: r.title, doc: r.doc, score: 0 };
          map[r.index].score += 0.5 * r.score / (maxB || 1);
        });
        return topK(Object.keys(map).map(function (key) { return map[key]; }), k || 5);
      }
      return tfidf.search(query, k);
    }
    // 布林搜尋：支援 AND / OR / NOT 與括號（詞彙層級）
    function booleanSearch(query) {
      ensure();
      var tokens = String(query).match(/\(|\)|\bAND\b|\bOR\b|\bNOT\b|[^\s()]+/gi) || [];
      var pos = 0;
      function peek() { return tokens[pos]; }
      function parseExpr() {
        var left = parseTerm();
        while (peek() && /^OR$/i.test(peek())) { pos++; left = unionSet(left, parseTerm()); }
        return left;
      }
      function parseTerm() {
        var left = parseFactor();
        while (peek() && /^AND$/i.test(peek())) { pos++; left = intersectSet(left, parseFactor()); }
        return left;
      }
      function parseFactor() {
        var t = peek();
        if (!t) return {};
        if (/^NOT$/i.test(t)) {
          pos++;
          var inner = parseFactor(), out = {};
          docs.forEach(function (d, i) { if (!inner[i]) out[i] = true; });
          return out;
        }
        if (t === '(') {
          pos++;
          var e = parseExpr();
          if (peek() === ')') pos++;
          return e;
        }
        pos++;
        return docsWithTerm(t);
      }
      function docsWithTerm(term) {
        var set = {};
        var termToks = docTokens(term);
        tfidf.tokenized.forEach(function (toks, i) {
          var hit = termToks.every(function (tt) { return toks.indexOf(tt) >= 0; });
          // 中文詞可能被切開，退回原文子字串比對
          if (!hit && docs[i].text && docs[i].text.indexOf(term) >= 0) hit = true;
          if (hit) set[i] = true;
        });
        return set;
      }
      function unionSet(a, b) { var o = {}; for (var k in a) o[k] = true; for (var k2 in b) o[k2] = true; return o; }
      function intersectSet(a, b) { var o = {}; for (var k in a) if (b[k]) o[k] = true; return o; }
      var resultSet = parseExpr();
      return Object.keys(resultSet).map(function (i) {
        return { index: Number(i), id: docs[i].id, title: docs[i].title, doc: docs[i] };
      });
    }
    if (initialDocs) addDocs(initialDocs);
    return {
      addDoc: addDoc, addDocs: addDocs, removeDoc: removeDoc,
      search: search, booleanSearch: booleanSearch,
      docs: function () { return docs.slice(); },
      size: function () { return docs.length; }
    };
  }

  var _corpusEngine = null;
  function corpusEngine() {
    if (!_corpusEngine) _corpusEngine = createSearchEngine(CORPUS);
    return _corpusEngine;
  }
  function searchCorpus(query, k, method) {
    return corpusEngine().search(query, k || 5, method || 'tfidf');
  }

  // 文件相似度矩陣（TF-IDF 餘弦）
  function similarityMatrix(docs) {
    var model = createTfidf(docs);
    return docs.map(function (_, i) {
      return docs.map(function (_, j) {
        return sparseCosine(model.docVectors[i], model.docVectors[j]);
      });
    });
  }

  function mostSimilarDocs(docs, index, k) {
    var model = createTfidf(docs);
    var scored = docs.map(function (doc, i) {
      return { index: i, id: doc.id || String(i), title: doc.title || '', doc: doc,
        score: i === index ? -1 : sparseCosine(model.docVectors[index], model.docVectors[i]) };
    });
    return topK(scored.filter(function (s) { return s.score >= 0; }), k || 3);
  }

  /* ---- 前綴樹（Trie）自動完成 ---- */
  function createTrie(words) {
    var root = { children: {}, end: false, word: null };
    function insert(word) {
      var node = root;
      for (var i = 0; i < word.length; i++) {
        var ch = word[i];
        if (!node.children[ch]) node.children[ch] = { children: {}, end: false, word: null };
        node = node.children[ch];
      }
      node.end = true; node.word = word;
    }
    function findNode(prefix) {
      var node = root;
      for (var i = 0; i < prefix.length; i++) {
        node = node.children[prefix[i]];
        if (!node) return null;
      }
      return node;
    }
    function collect(node, out, limit) {
      if (out.length >= limit) return;
      if (node.end) out.push(node.word);
      for (var ch in node.children) {
        collect(node.children[ch], out, limit);
        if (out.length >= limit) return;
      }
    }
    function autocomplete(prefix, limit) {
      limit = limit || 10;
      var node = findNode(prefix);
      if (!node) return [];
      var out = [];
      collect(node, out, limit);
      return out;
    }
    function has(word) { var n = findNode(word); return !!(n && n.end); }
    (words || []).forEach(insert);
    return { insert: insert, autocomplete: autocomplete, has: has };
  }

  var _dictTrie = null;
  function autocomplete(prefix, limit) {
    if (!_dictTrie) {
      var enWords = [];
      CORPUS.forEach(function (d) {
        tokenizeEnglish(d.text, { keepPunct: false }).forEach(function (t) {
          if (/^[a-z]+$/.test(t)) enWords.push(t);
        });
      });
      _dictTrie = createTrie(unique(ZH_DICT.concat(enWords)));
    }
    return _dictTrie.autocomplete(prefix, limit);
  }

  /* ============================================================
   * 6. 情感分析：詞典法（否定 / 強度副詞）中英雙語
   * ============================================================ */

  function analyzeSentiment(text) {
    var s = String(text || '');
    var hits = [];
    var score = 0;

    // 中文：以詞典詞子字串掃描，檢查前綴否定與強度
    var zhWords = Object.keys(SENTIMENT_ZH).sort(function (a, b) { return b.length - a.length; });
    var consumed = new Array(s.length).fill(false);
    zhWords.forEach(function (word) {
      var idx = 0;
      while (true) {
        idx = s.indexOf(word, idx);
        if (idx < 0) break;
        var overlap = false;
        for (var i = idx; i < idx + word.length; i++) if (consumed[i]) overlap = true;
        if (!overlap) {
          for (var j = idx; j < idx + word.length; j++) consumed[j] = true;
          var weight = SENTIMENT_ZH[word];
          var prefix = s.slice(Math.max(0, idx - 4), idx);
          var negated = false, multiplier = 1;
          // 詞本身已含否定（如「不喜歡」）時不再翻轉
          if (!/^(不|沒)/.test(word)) {
            NEGATORS_ZH.forEach(function (neg) {
              if (prefix.slice(-neg.length) === neg || prefix.indexOf(neg) >= 0 && prefix.length - prefix.lastIndexOf(neg) <= 3) {
                negated = true;
              }
            });
          }
          for (var inten in INTENSIFIERS_ZH) {
            if (prefix.slice(-inten.length) === inten) multiplier = INTENSIFIERS_ZH[inten];
          }
          var contribution = weight * multiplier * (negated ? -1 : 1);
          score += contribution;
          hits.push({ word: word, weight: weight, multiplier: multiplier,
            negated: negated, contribution: contribution, lang: 'zh' });
        }
        idx += word.length;
      }
    });

    // 英文：token 掃描，前 2 個 token 內的否定/強度
    var enToks = tokenizeEnglish(s, { keepPunct: false });
    enToks.forEach(function (tok, i) {
      var base = SENTIMENT_EN[tok] != null ? SENTIMENT_EN[tok] : SENTIMENT_EN[lemmatize(tok)];
      if (base == null) return;
      var negated = false, multiplier = 1;
      for (var back = 1; back <= 2 && i - back >= 0; back++) {
        var prev = enToks[i - back];
        if (NEGATORS_EN[prev]) negated = true;
        if (INTENSIFIERS_EN[prev]) multiplier = INTENSIFIERS_EN[prev];
      }
      var contribution = base * multiplier * (negated ? -1 : 1);
      score += contribution;
      hits.push({ word: tok, weight: base, multiplier: multiplier,
        negated: negated, contribution: contribution, lang: 'en' });
    });

    var positive = 0, negative = 0;
    hits.forEach(function (h) {
      if (h.contribution > 0) positive += h.contribution;
      else negative += h.contribution;
    });
    // 正規化到 (-1,1)：tanh 式壓縮
    var normalized = score === 0 ? 0 : score / (Math.abs(score) + 3);
    var label = normalized > 0.08 ? 'positive' : (normalized < -0.08 ? 'negative' : 'neutral');
    var labelZh = label === 'positive' ? '正面' : (label === 'negative' ? '負面' : '中性');
    return {
      score: score, normalized: normalized, label: label, labelZh: labelZh,
      positive: positive, negative: negative, hits: hits,
      note: '詞典法教學示意，非專業情感模型'
    };
  }

  // 逐句情感時間軸
  function sentimentTimeline(text) {
    return splitSentences(text).map(function (sent, i) {
      var r = analyzeSentiment(sent);
      return { index: i, sentence: sent, score: r.score, normalized: r.normalized, label: r.label };
    });
  }

  /* ============================================================
   * 7. Naive Bayes 文本分類器（多項式，Laplace 平滑）
   * ============================================================ */

  function trainNaiveBayes(samples, opts) {
    opts = opts || {};
    var alpha = opts.alpha == null ? 1 : opts.alpha;
    var classCounts = {};
    var wordCounts = {};   // label -> {token: count}
    var classTokenTotal = {};
    var vocabSet = {};
    samples.forEach(function (sample) {
      var label = sample.label;
      classCounts[label] = (classCounts[label] || 0) + 1;
      if (!wordCounts[label]) { wordCounts[label] = {}; classTokenTotal[label] = 0; }
      var toks = docTokens(sample.text);
      // 中文補 bigram 特徵提升短文本分類
      toks = toks.concat(charNgrams(sample.text, 2));
      toks.forEach(function (t) {
        vocabSet[t] = true;
        wordCounts[label][t] = (wordCounts[label][t] || 0) + 1;
        classTokenTotal[label]++;
      });
    });
    var labels = Object.keys(classCounts);
    var vocabSize = Object.keys(vocabSet).length;
    var totalSamples = samples.length;

    function classify(text) {
      var toks = docTokens(text).concat(charNgrams(text, 2));
      var logProbs = {};
      labels.forEach(function (label) {
        var lp = Math.log(classCounts[label] / totalSamples);
        var denom = classTokenTotal[label] + alpha * vocabSize;
        toks.forEach(function (t) {
          var count = wordCounts[label][t] || 0;
          lp += Math.log((count + alpha) / denom);
        });
        logProbs[label] = lp;
      });
      // softmax 轉機率
      var maxLp = Math.max.apply(null, labels.map(function (l) { return logProbs[l]; }));
      var probs = {}, sumExp = 0;
      labels.forEach(function (label) {
        probs[label] = Math.exp(logProbs[label] - maxLp);
        sumExp += probs[label];
      });
      labels.forEach(function (label) { probs[label] /= sumExp; });
      var best = labels[0];
      labels.forEach(function (label) { if (probs[label] > probs[best]) best = label; });
      return { label: best, probabilities: probs, logProbabilities: logProbs };
    }

    function topWords(label, k) {
      var counts = wordCounts[label] || {};
      return Object.keys(counts)
        .map(function (t) { return { token: t, count: counts[t] }; })
        .sort(function (a, b) { return b.count - a.count; })
        .slice(0, k || 10);
    }

    return {
      classify: classify, predict: classify, labels: labels,
      vocabSize: vocabSize, classCounts: classCounts, topWords: topWords
    };
  }

  function evaluateClassifier(classifier, samples) {
    var correct = 0;
    var confusion = {};
    samples.forEach(function (s) {
      var pred = classifier.classify(s.text).label;
      if (pred === s.label) correct++;
      var key = s.label + '->' + pred;
      confusion[key] = (confusion[key] || 0) + 1;
    });
    return {
      accuracy: samples.length ? correct / samples.length : 0,
      correct: correct, total: samples.length, confusion: confusion
    };
  }

  // 內建標註集：確定性切分 train/test 並回報準確率
  function builtinNaiveBayes(seed) {
    var rng = makeRng(seed == null ? 7 : seed);
    // 分層切分：每個標籤各自洗牌後 75/25，確保 test 類別比例代表性
    var byLabel = {};
    LABELED_SAMPLES.forEach(function (sample) {
      if (!byLabel[sample.label]) byLabel[sample.label] = [];
      byLabel[sample.label].push(sample);
    });
    var train = [], test = [];
    Object.keys(byLabel).forEach(function (label) {
      var group = shuffle(byLabel[label], rng);
      var splitAt = Math.floor(group.length * 0.75);
      train = train.concat(group.slice(0, splitAt));
      test = test.concat(group.slice(splitAt));
    });
    var model = trainNaiveBayes(train);
    var evaluation = evaluateClassifier(model, test);
    return { model: model, trainSize: train.length, testSize: test.length, evaluation: evaluation };
  }

  var _sentimentNB = null;
  function classifySentimentNB(text) {
    if (!_sentimentNB) _sentimentNB = trainNaiveBayes(LABELED_SAMPLES);
    return _sentimentNB.classify(text);
  }

  /* ============================================================
   * 8. Markov 鏈文本生成（詞級 / 字元級，任意階數）
   * ============================================================ */

  function trainMarkov(texts, opts) {
    opts = opts || {};
    var order = opts.order || 2;
    var level = opts.level || 'word'; // 'word' | 'char'
    var corpus = Array.isArray(texts) ? texts : [texts];
    var chains = {};   // contextKey -> {next: count}
    var starts = [];
    function tokensOf(text) {
      if (level === 'char') return tokenizeZhChars(text, { keepPunct: true });
      return tokenize(text, { keepPunct: true });
    }
    corpus.forEach(function (text) {
      splitSentences(text).forEach(function (sent) {
        var toks = tokensOf(sent);
        if (toks.length <= order) return;
        starts.push(toks.slice(0, order));
        for (var i = 0; i + order < toks.length; i++) {
          var key = toks.slice(i, i + order).join('\u0001');
          var next = toks[i + order];
          if (!chains[key]) chains[key] = {};
          chains[key][next] = (chains[key][next] || 0) + 1;
        }
        // 結尾標記
        var endKey = toks.slice(toks.length - order).join('\u0001');
        if (!chains[endKey]) chains[endKey] = {};
        chains[endKey]['\u0002END'] = (chains[endKey]['\u0002END'] || 0) + 1;
      });
    });

    function generate(opts2) {
      opts2 = opts2 || {};
      var rng = makeRng(opts2.seed == null ? 42 : opts2.seed);
      var maxLength = opts2.length || 40;
      var temperature = opts2.temperature == null ? 1 : opts2.temperature;
      var context;
      if (opts2.seedText) {
        var seedToks = tokensOf(opts2.seedText);
        context = seedToks.slice(-order);
        while (context.length < order) context.unshift(seedToks[0] || '');
      } else {
        context = choice(starts, rng).slice();
      }
      var out = context.slice();
      for (var step = 0; step < maxLength; step++) {
        var key = context.join('\u0001');
        var nextMap = chains[key];
        if (!nextMap) break;
        var candidates = Object.keys(nextMap);
        var weights = candidates.map(function (c) {
          return Math.pow(nextMap[c], 1 / Math.max(temperature, 0.05));
        });
        var next = candidates[weightedIndex(weights, rng)];
        if (next === '\u0002END') break;
        out.push(next);
        context = context.slice(1).concat([next]);
      }
      var text = level === 'char'
        ? out.join('')
        : out.join(' ').replace(/ ([，。！？、；：,.!?;:])/g, '$1');
      return { text: text, tokens: out, order: order, level: level };
    }

    // 困惑度（perplexity）：越低表示模型越能預測文本
    function perplexity(text) {
      var toks = tokensOf(text);
      if (toks.length <= order) return Infinity;
      var logProb = 0, count = 0;
      for (var i = 0; i + order < toks.length; i++) {
        var key = toks.slice(i, i + order).join('\u0001');
        var nextMap = chains[key] || {};
        var total = 0;
        for (var k in nextMap) total += nextMap[k];
        var p = ((nextMap[toks[i + order]] || 0) + 0.1) / (total + 0.1 * 100);
        logProb += Math.log(p);
        count++;
      }
      return Math.exp(-logProb / count);
    }

    return {
      generate: generate, perplexity: perplexity,
      states: Object.keys(chains).length, order: order, level: level
    };
  }

  var _corpusMarkov = null;
  function generateFromCorpus(opts) {
    opts = opts || {};
    if (!_corpusMarkov || _corpusMarkov.order !== (opts.order || 2) ||
        _corpusMarkov.level !== (opts.level || 'word')) {
      _corpusMarkov = trainMarkov(CORPUS.map(function (d) { return d.text; }), opts);
    }
    return _corpusMarkov.generate(opts);
  }

  /* ============================================================
   * 9. 實體抽取：數字 / 日期 / 地名 / 人名 / 聯絡資訊
   * ============================================================ */

  var ZH_NUMERAL = { '零': 0, '一': 1, '二': 2, '兩': 2, '三': 3, '四': 4, '五': 5,
    '六': 6, '七': 7, '八': 8, '九': 9, '十': 10, '百': 100, '千': 1000, '萬': 10000, '億': 100000000 };

  // 中文數字解析（簡化版：一百二十三、兩萬五千）
  function parseZhNumber(str) {
    var s = String(str || '').trim();
    if (!s) return null;
    if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
    var result = 0, section = 0, current = 0, seen = false;
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (ZH_NUMERAL[ch] == null) continue;
      seen = true;
      var v = ZH_NUMERAL[ch];
      if (v < 10) {
        current = v;
      } else if (v === 10 || v === 100 || v === 1000) {
        if (current === 0) current = 1;
        section += current * v;
        current = 0;
      } else { // 萬 / 億
        section = (section + current) * v;
        result += section;
        section = 0; current = 0;
      }
    }
    if (!seen) return null;
    return result + section + current;
  }

  function extractEntities(text) {
    var s = String(text || '');
    var entities = [];
    function push(type, value, index, extra) {
      var e = { type: type, value: value, index: index };
      if (extra) for (var k in extra) e[k] = extra[k];
      entities.push(e);
    }
    var m;
    var emailRe = /[\w.+-]+@[\w-]+\.[\w.]+/g;
    while ((m = emailRe.exec(s))) push('email', m[0], m.index);
    var urlRe = /https?:\/\/[^\s，。]+/g;
    while ((m = urlRe.exec(s))) push('url', m[0], m.index);
    var phoneRe = /(?:\+?886[-\s]?)?09\d{2}[-\s]?\d{3}[-\s]?\d{3}/g;
    while ((m = phoneRe.exec(s))) push('phone', m[0], m.index);
    var dateRe = /(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?/g;
    while ((m = dateRe.exec(s))) {
      push('date', m[0], m.index, { year: +m[1], month: +m[2], day: +m[3] });
    }
    var dateRe2 = /(\d{1,2})月(\d{1,2})日/g;
    while ((m = dateRe2.exec(s))) {
      var coveredByFullDate = entities.some(function (e) {
        return e.type === 'date' && m.index >= e.index && m.index < e.index + e.value.length;
      });
      if (!coveredByFullDate) {
        push('date', m[0], m.index, { month: +m[1], day: +m[2] });
      }
    }
    var timeRe = /(\d{1,2})[:點](\d{2})?分?/g;
    while ((m = timeRe.exec(s))) {
      if (+m[1] <= 24) push('time', m[0], m.index, { hour: +m[1], minute: m[2] ? +m[2] : 0 });
    }
    var moneyRe = /(?:NT\$|新台幣|台幣|\$)\s*([\d,]+(?:\.\d+)?)|([\d,]+)\s*(?:元|塊)/g;
    while ((m = moneyRe.exec(s))) {
      var amount = parseFloat(String(m[1] || m[2]).replace(/,/g, ''));
      push('money', m[0], m.index, { amount: amount, currency: 'TWD' });
    }
    var numRe = /\d+(?:\.\d+)?%?/g;
    while ((m = numRe.exec(s))) {
      // 跳過已屬日期/電話範圍的數字（粗略：檢查是否被其他實體涵蓋）
      var covered = entities.some(function (e) {
        return m.index >= e.index && m.index < e.index + e.value.length &&
          (e.type === 'date' || e.type === 'phone' || e.type === 'money');
      });
      if (!covered) push('number', m[0], m.index, { numeric: parseFloat(m[0]) });
    }
    var zhNumRe = /[零一二兩三四五六七八九十百千萬億]+/g;
    while ((m = zhNumRe.exec(s))) {
      if (m[0].length >= 2) {
        push('number', m[0], m.index, { numeric: parseZhNumber(m[0]) });
      }
    }
    PLACES_ZH.forEach(function (place) {
      var idx = s.indexOf(place);
      while (idx >= 0) {
        push('place', place, idx);
        idx = s.indexOf(place, idx + place.length);
      }
    });
    PERSONS_ZH.forEach(function (person) {
      var idx = s.indexOf(person);
      while (idx >= 0) {
        push('person', person, idx);
        idx = s.indexOf(person, idx + person.length);
      }
    });
    // 「我叫 X」人名擷取
    var nameRe = /(?:我叫|我是|名字是|my name is)\s*([A-Za-z\u4e00-\u9fff]{1,12})/i;
    var nm = nameRe.exec(s);
    if (nm) push('person', nm[1], nm.index + nm[0].indexOf(nm[1]), { source: 'self-intro' });
    entities.sort(function (a, b) { return a.index - b.index; });
    return entities;
  }

  /* ============================================================
   * 10. 聊天機器人：意圖匹配 + 實體 + 上下文記憶
   * ============================================================ */

  var JOKES = [
    '為什麼電腦去看醫生？因為它有病毒。',
    '為什麼程式設計師分不清萬聖節和聖誕節？因為 Oct 31 等於 Dec 25。',
    '珍珠奶茶為什麼不說話？因為它有很多珍珠（真心話）說不出口。',
    '為什麼威士忌不參加賽跑？因為它怕被蒸餾（蒸發）掉體力。',
    '我問 Siri 天氣如何，它說：我住在雲端，外面看起來很雲。',
    '為什麼數學書很憂鬱？因為它有太多問題。',
    '夜市老闆為什麼總是笑？因為生意「蚵」以，日子過得「煎」單快樂。'
  ];

  var INTENTS = [
    { name: 'greeting', label: '打招呼',
      patterns: [/^(你好|您好|哈囉|嗨|早安|午安|晚安)/, /^(hello|hi|hey)\b/i, /你好嗎/, /最近好嗎/],
      responses: ['你好！我是 WhiskyBoss NLP 小助手，可以聊天、查天氣概念、講笑話、聊威士忌。',
        '哈囉！今天想聊什麼？輸入「幫助」看我會什麼。', '你好呀！很高興見到你。'] },
    { name: 'goodbye', label: '道別',
      patterns: [/再見|掰掰|拜拜|goodbye|bye/i],
      responses: ['再見！祝你有美好的一天。', '掰掰，下次再聊！'] },
    { name: 'thanks', label: '感謝',
      patterns: [/謝謝|感謝|thank/i],
      responses: ['不客氣！能幫上忙很開心。', '不用謝，這是我的榮幸。'] },
    { name: 'weather', label: '天氣',
      patterns: [/天氣|下雨|颱風|氣溫|weather|rain/i],
      responses: ['我沒有即時氣象資料（示意），但台灣夏季午後常有雷陣雨，出門記得帶傘。想查哪個城市的天氣概念？',
        '天氣變化快，建議查看中央氣象署的即時預報。我可以聊聊颱風或氣候科學喔。'] },
    { name: 'joke', label: '笑話',
      patterns: [/笑話|好笑|joke|funny/i],
      responses: JOKES },
    { name: 'whisky', label: '威士忌',
      patterns: [/威士忌|whisky|whiskey|單一麥芽|酒廠/i],
      responses: ['威士忌在橡木桶熟成，雪莉桶帶果香、波本桶帶香草蜂蜜。台灣威士忌因亞熱帶氣候熟成快、果香濃。未滿十八歲禁止飲酒，酒後不開車。',
        '品飲威士忌先聞香、再小口品嚐餘韻。想聊蘇格蘭、日本還是台灣威士忌？未滿十八歲禁止飲酒。'] },
    { name: 'food', label: '美食',
      patterns: [/好吃|美食|夜市|珍珠奶茶|牛肉麵|餓|food|eat/i],
      responses: ['台灣夜市必吃：雞排、珍珠奶茶、臭豆腐、蚵仔煎。你最喜歡哪一攤？',
        '牛肉麵、滷肉飯、小籠包都是台灣代表美食。想找哪個城市的美食？'] },
    { name: 'travel', label: '旅遊',
      patterns: [/旅遊|旅行|景點|去哪|travel|trip/i],
      responses: ['台灣旅遊推薦：阿里山日出、太魯閣峽谷、日月潭、九份老街、墾丁海灘。你喜歡山還是海？',
        '環島旅行可以搭火車，東海岸風景特別美。想規劃幾天的行程？'] },
    { name: 'ai', label: '人工智慧',
      patterns: [/人工智慧|機器學習|深度學習|\bAI\b|語言模型|神經網路/i],
      responses: ['人工智慧用資料訓練模型，深度學習與 Transformer 改變了自然語言處理。這個實驗室就有分詞、詞向量與 LDA 教學示意。',
        '我本身是規則式聊天機器人（意圖匹配），不是大型語言模型，但可以示範 NLP 基本概念。'] },
    { name: 'name', label: '自我介紹',
      patterns: [/你叫什麼|你的名字|你是誰|your name|who are you/i],
      responses: ['我是 WhiskyBoss NLP 小助手，WhiskyBoss Everything AI 實驗室的一部分。'] },
    { name: 'time', label: '時間',
      patterns: [/幾點|時間|time|日期|今天幾號/i],
      responses: ['我無法讀取你的裝置時鐘（純邏輯示意），請看工作列時鐘。需要我幫忙計算日期嗎？'] },
    { name: 'help', label: '幫助',
      patterns: [/幫助|幫忙|help|你會什麼|功能/i],
      responses: ['我可以：打招呼、講笑話、聊威士忌（未滿十八歲禁止飲酒）、美食、旅遊、天氣概念、人工智慧。也可以試著告訴我你的名字，我會記住。'] },
    { name: 'sentiment', label: '情緒',
      patterns: [/開心|快樂|難過|傷心|生氣|累|happy|sad/i],
      responses: ['聽起來你的心情有起伏。想聊聊發生什麼事嗎？我可以講個笑話逗你開心。',
        '情緒是生活的一部分，休息一下、聽聽音樂或去散步都很好。'] }
  ];

  var FALLBACK_RESPONSES = [
    '嗯，這個我還不太懂（示意機器人）。試試問我笑話、威士忌、美食或旅遊？',
    '有趣的話題！我目前只會固定意圖，輸入「幫助」看看我會什麼。',
    '我還在學習中。可以換個說法嗎？例如「講個笑話」或「推薦美食」。'
  ];

  function detectIntent(text) {
    var s = String(text || '');
    for (var i = 0; i < INTENTS.length; i++) {
      var intent = INTENTS[i];
      for (var j = 0; j < intent.patterns.length; j++) {
        if (intent.patterns[j].test(s)) {
          return { intent: intent.name, label: intent.label, confidence: 0.9 };
        }
      }
    }
    return { intent: 'fallback', label: '未知', confidence: 0.2 };
  }

  function createChatbot(opts) {
    opts = opts || {};
    var rng = makeRng(opts.seed == null ? 123 : opts.seed);
    var context = { userName: null, lastIntent: null, turn: 0, history: [], topics: {} };

    function reply(message) {
      var s = String(message || '').trim();
      context.turn++;
      var entities = extractEntities(s);
      // 記住名字
      var nameEntity = entities.filter(function (e) { return e.type === 'person' && e.source === 'self-intro'; })[0];
      if (nameEntity) context.userName = nameEntity.value;
      var detected = detectIntent(s);
      var intentName = detected.intent;
      var response;
      if (nameEntity && intentName === 'fallback') {
        response = '你好，' + context.userName + '！我記住你的名字了。想聊什麼？';
        intentName = 'introduction';
      } else if (intentName === 'fallback') {
        // 嘗試用語料搜尋回答知識型問題
        var hits = searchCorpus(s, 1);
        if (hits.length && hits[0].score > 0.25) {
          response = '關於這個，我在內建語料找到一篇「' + hits[0].title + '」：' +
            hits[0].doc.text.slice(0, 90) + '……（教學示意語料）';
          intentName = 'knowledge';
        } else {
          response = choice(FALLBACK_RESPONSES, rng);
        }
      } else {
        var intent = INTENTS.filter(function (it) { return it.name === intentName; })[0];
        response = choice(intent.responses, rng);
        if (intentName === 'greeting' && context.userName) {
          response = context.userName + '，' + response;
        }
        // 追問天氣城市
        if (intentName === 'weather') {
          var place = entities.filter(function (e) { return e.type === 'place'; })[0];
          if (place) {
            response = place.value + '的天氣我沒有即時資料（示意），請查中央氣象署。' +
              '一般來說台灣夏季炎熱午後雷陣雨，冬季北部濕冷、南部溫暖。';
          }
        }
      }
      context.lastIntent = intentName;
      context.topics[intentName] = (context.topics[intentName] || 0) + 1;
      context.history.push({ user: s, bot: response, intent: intentName });
      if (context.history.length > 50) context.history.shift();
      return {
        response: response, intent: intentName, label: detected.label,
        confidence: detected.confidence, entities: entities,
        context: { userName: context.userName, turn: context.turn, lastIntent: context.lastIntent }
      };
    }
    function reset() {
      context = { userName: null, lastIntent: null, turn: 0, history: [], topics: {} };
    }
    return { reply: reply, reset: reset, context: function () { return context; } };
  }

  /* ============================================================
   * 11. 詞向量玩具：共現矩陣 + PPMI + SVD-lite（冪迭代）
   * ============================================================ */

  function corpusTokenSequences(docs) {
    return docs.map(function (d) {
      var text = typeof d === 'string' ? d : d.text;
      return removeStopwords(tokenize(text, { keepPunct: false }))
        .filter(function (t) { return t.length >= 2; });
    });
  }

  // 共現矩陣：滑動視窗內詞對計數（距離加權）
  function cooccurrenceMatrix(sequences, vocabIndex, windowSize) {
    var V = Object.keys(vocabIndex).length;
    var matrix = [];
    for (var i = 0; i < V; i++) matrix.push(new Array(V).fill(0));
    sequences.forEach(function (seq) {
      for (var pos = 0; pos < seq.length; pos++) {
        var center = vocabIndex[seq[pos]];
        if (center == null) continue;
        for (var off = -windowSize; off <= windowSize; off++) {
          if (off === 0) continue;
          var q = pos + off;
          if (q < 0 || q >= seq.length) continue;
          var ctx = vocabIndex[seq[q]];
          if (ctx == null) continue;
          matrix[center][ctx] += 1 / Math.abs(off);
        }
      }
    });
    return matrix;
  }

  // PPMI：max(0, log P(x,y) / (P(x)P(y)))
  function ppmiMatrix(cooc) {
    var V = cooc.length;
    var rowSum = cooc.map(sum);
    var total = sum(rowSum) || 1;
    var out = [];
    for (var i = 0; i < V; i++) {
      out.push(new Array(V).fill(0));
      for (var j = 0; j < V; j++) {
        if (cooc[i][j] <= 0) continue;
        var pxy = cooc[i][j] / total;
        var px = rowSum[i] / total;
        var py = rowSum[j] / total;
        var pmi = Math.log(pxy / (px * py));
        out[i][j] = Math.max(0, pmi);
      }
    }
    return out;
  }

  // 冪迭代求最大特徵向量/值（對稱矩陣）
  function powerIteration(matrix, seed, iterations) {
    var n = matrix.length;
    var rng = makeRng(seed || 1);
    var v = [];
    for (var i = 0; i < n; i++) v.push(rng() - 0.5);
    v = normalizeVec(v);
    iterations = iterations || 100;
    for (var iter = 0; iter < iterations; iter++) {
      var w = new Array(n).fill(0);
      for (var r = 0; r < n; r++) {
        var row = matrix[r], s = 0;
        for (var c = 0; c < n; c++) if (row[c]) s += row[c] * v[c];
        w[r] = s;
      }
      var nw = norm(w);
      if (nw === 0) break;
      var next = w.map(function (x) { return x / nw; });
      var diff = euclidean(next, v);
      v = next;
      if (diff < 1e-8) break;
    }
    // Rayleigh 商求特徵值
    var lambda = 0;
    for (var r2 = 0; r2 < n; r2++) {
      var s2 = 0;
      for (var c2 = 0; c2 < n; c2++) s2 += matrix[r2][c2] * v[c2];
      lambda += v[r2] * s2;
    }
    return { vector: v, value: lambda };
  }

  // SVD-lite：對 PPMI 矩陣逐一抽取主成分並 deflate（教學示意）
  function svdLite(matrix, dim, seed) {
    var n = matrix.length;
    // 複製矩陣以便 deflation
    var work = matrix.map(function (row) { return row.slice(); });
    var components = [];
    for (var d = 0; d < dim; d++) {
      var eig = powerIteration(work, (seed || 1) + d * 17, 80);
      components.push(eig);
      // work -= lambda * v v^T
      for (var i = 0; i < n; i++) {
        for (var j = 0; j < n; j++) {
          work[i][j] -= eig.value * eig.vector[i] * eig.vector[j];
        }
      }
    }
    return components;
  }

  function trainEmbeddings(docs, opts) {
    opts = opts || {};
    var dim = opts.dim || 20;
    var windowSize = opts.window || 4;
    var minCount = opts.minCount || 2;
    var sequences = corpusTokenSequences(docs || CORPUS);
    var freq = {};
    sequences.forEach(function (seq) {
      seq.forEach(function (t) { freq[t] = (freq[t] || 0) + 1; });
    });
    var vocab = Object.keys(freq)
      .filter(function (t) { return freq[t] >= minCount; })
      .sort(function (a, b) { return freq[b] - freq[a]; })
      .slice(0, opts.maxVocab || 220);
    var vocabIndex = {};
    vocab.forEach(function (w, i) { vocabIndex[w] = i; });
    var cooc = cooccurrenceMatrix(sequences, vocabIndex, windowSize);
    var ppmi = ppmiMatrix(cooc);
    var components = svdLite(ppmi, Math.min(dim, vocab.length), opts.seed || 3);
    var vectors = {};
    vocab.forEach(function (word, i) {
      vectors[word] = components.map(function (comp) {
        return comp.vector[i] * Math.sqrt(Math.abs(comp.value));
      });
    });

    function vector(word) { return vectors[word] || null; }
    function similarity(a, b) {
      if (!vectors[a] || !vectors[b]) return null;
      return cosine(vectors[a], vectors[b]);
    }
    function mostSimilar(word, k) {
      k = k || 5;
      if (!vectors[word]) return [];
      var scored = vocab.filter(function (w) { return w !== word; })
        .map(function (w) { return { word: w, score: cosine(vectors[word], vectors[w]) }; });
      return topK(scored, k);
    }
    function nearestToVector(vec, exclude, k) {
      var scored = vocab.filter(function (w) { return exclude.indexOf(w) < 0; })
        .map(function (w) { return { word: w, score: cosine(vec, vectors[w]) }; });
      return topK(scored, k || 5);
    }
    // 類比：a - b + c ≈ ?（如 國王-男人+女人≈女王 的教學演示）
    function analogy(a, b, c, k) {
      if (!vectors[a] || !vectors[b] || !vectors[c]) return [];
      var target = vectors[a].map(function (x, i) {
        return x - vectors[b][i] + vectors[c][i];
      });
      return nearestToVector(target, [a, b, c], k || 5);
    }
    function sentenceVector(text) {
      var toks = removeStopwords(tokenize(text, { keepPunct: false }));
      var acc = new Array(components.length).fill(0);
      var used = 0;
      toks.forEach(function (t) {
        if (vectors[t]) {
          used++;
          for (var i = 0; i < acc.length; i++) acc[i] += vectors[t][i];
        }
      });
      if (used) acc = acc.map(function (x) { return x / used; });
      return acc;
    }
    return {
      vocab: vocab, vectors: vectors, dim: components.length,
      vector: vector, similarity: similarity, mostSimilar: mostSimilar,
      analogy: analogy, sentenceVector: sentenceVector,
      note: 'PPMI + SVD-lite（冪迭代 deflation）教學示意，語料小、向量僅供概念演示'
    };
  }

  var _embeddings = null;
  function defaultEmbeddings() {
    if (!_embeddings) _embeddings = trainEmbeddings(CORPUS, { dim: 20 });
    return _embeddings;
  }

  /* ---- Skip-gram 負採樣-lite（教學版 SGD） ---- */
  function trainSkipGram(docs, opts) {
    opts = opts || {};
    var dim = opts.dim || 24;
    var windowSize = opts.window || 3;
    var epochs = opts.epochs || 30;
    var negative = opts.negative || 5;
    var lr = opts.learningRate || 0.05;
    var rng = makeRng(opts.seed == null ? 11 : opts.seed);
    var sequences = corpusTokenSequences(docs || CORPUS);
    var freq = {};
    sequences.forEach(function (seq) {
      seq.forEach(function (t) { freq[t] = (freq[t] || 0) + 1; });
    });
    var vocab = Object.keys(freq).filter(function (t) { return freq[t] >= 2; })
      .sort(function (a, b) { return freq[b] - freq[a]; }).slice(0, 200);
    var vocabIndex = {};
    vocab.forEach(function (w, i) { vocabIndex[w] = i; });
    var V = vocab.length;
    function randomVec() {
      var v = [];
      for (var i = 0; i < dim; i++) v.push((rng() - 0.5) / dim);
      return v;
    }
    var inVec = vocab.map(randomVec);
    var outVec = vocab.map(function () { return new Array(dim).fill(0); });
    // 負採樣分布：freq^0.75
    var negWeights = vocab.map(function (w) { return Math.pow(freq[w], 0.75); });
    function sigmoid(x) { return 1 / (1 + Math.exp(-clamp(x, -15, 15))); }
    var lossHistory = [];

    for (var epoch = 0; epoch < epochs; epoch++) {
      var totalLoss = 0, pairs = 0;
      var epochLr = lr * (1 - epoch / (epochs + 1)) + 0.001;
      sequences.forEach(function (seq) {
        var ids = seq.map(function (t) { return vocabIndex[t]; })
          .filter(function (id) { return id != null; });
        for (var pos = 0; pos < ids.length; pos++) {
          var center = ids[pos];
          for (var off = -windowSize; off <= windowSize; off++) {
            if (off === 0) continue;
            var q = pos + off;
            if (q < 0 || q >= ids.length) continue;
            var context = ids[q];
            // 正樣本 + 負樣本
            var samples = [{ id: context, label: 1 }];
            for (var ns = 0; ns < negative; ns++) {
              var negId = weightedIndex(negWeights, rng);
              if (negId !== context) samples.push({ id: negId, label: 0 });
            }
            var gradIn = new Array(dim).fill(0);
            samples.forEach(function (sample) {
              var score = dot(inVec[center], outVec[sample.id]);
              var pred = sigmoid(score);
              var g = (sample.label - pred) * epochLr;
              totalLoss += -(sample.label * Math.log(pred + 1e-9) +
                (1 - sample.label) * Math.log(1 - pred + 1e-9));
              pairs++;
              for (var d = 0; d < dim; d++) {
                gradIn[d] += g * outVec[sample.id][d];
                outVec[sample.id][d] += g * inVec[center][d];
              }
            });
            for (var d2 = 0; d2 < dim; d2++) inVec[center][d2] += gradIn[d2];
          }
        }
      });
      lossHistory.push(pairs ? totalLoss / pairs : 0);
    }

    // 平均中心化：移除所有向量共有的主方向，避免餘弦相似度全面偏高
    var meanVec = new Array(dim).fill(0);
    inVec.forEach(function (v) {
      for (var d3 = 0; d3 < dim; d3++) meanVec[d3] += v[d3] / Math.max(V, 1);
    });
    var vectors = {};
    vocab.forEach(function (w, i) {
      vectors[w] = inVec[i].map(function (x, d4) { return x - meanVec[d4]; });
    });
    function mostSimilar(word, k) {
      if (!vectors[word]) return [];
      var scored = vocab.filter(function (w) { return w !== word; })
        .map(function (w) { return { word: w, score: cosine(vectors[word], vectors[w]) }; });
      return topK(scored, k || 5);
    }
    return {
      vocab: vocab, vectors: vectors, dim: dim, lossHistory: lossHistory,
      mostSimilar: mostSimilar,
      similarity: function (a, b) {
        return vectors[a] && vectors[b] ? cosine(vectors[a], vectors[b]) : null;
      },
      note: 'skip-gram 負採樣教學版（小語料、少 epoch），僅供概念演示'
    };
  }

  /* ============================================================
   * 12. 抽取式摘要：TF-IDF 句子評分 + TextRank-lite
   * ============================================================ */

  function sentenceScoresTfidf(sentences) {
    if (!sentences.length) return [];
    var model = createTfidf(sentences.map(function (s) { return { text: s }; }));
    return sentences.map(function (sent, i) {
      var vec = model.docVectors[i];
      var score = 0;
      for (var term in vec) score += vec[term] * (model.idf[term] || 0);
      // 位置加權：開頭句通常較重要
      var positionBonus = 1 + 0.3 / (i + 1);
      // 長度懲罰：過短或過長句子降權
      var len = sent.length;
      var lengthFactor = len < 8 ? 0.5 : (len > 120 ? 0.8 : 1);
      return score * positionBonus * lengthFactor;
    });
  }

  // TextRank：句子相似度圖 + PageRank 迭代
  function textRankScores(sentences, opts) {
    opts = opts || {};
    var damping = opts.damping || 0.85;
    var iterations = opts.iterations || 50;
    var n = sentences.length;
    if (!n) return [];
    var model = createTfidf(sentences.map(function (s) { return { text: s }; }));
    var sim = [];
    for (var i = 0; i < n; i++) {
      sim.push([]);
      for (var j = 0; j < n; j++) {
        sim[i].push(i === j ? 0 : sparseCosine(model.docVectors[i], model.docVectors[j]));
      }
    }
    var outSum = sim.map(sum);
    var rank = new Array(n).fill(1 / n);
    for (var iter = 0; iter < iterations; iter++) {
      var next = new Array(n).fill((1 - damping) / n);
      for (var a = 0; a < n; a++) {
        for (var b = 0; b < n; b++) {
          if (sim[b][a] > 0 && outSum[b] > 0) {
            next[a] += damping * rank[b] * sim[b][a] / outSum[b];
          }
        }
      }
      var diff = 0;
      for (var c = 0; c < n; c++) diff += Math.abs(next[c] - rank[c]);
      rank = next;
      if (diff < 1e-6) break;
    }
    return rank;
  }

  function summarize(text, opts) {
    opts = opts || {};
    var sentences = splitSentences(text);
    if (!sentences.length) return { summary: '', sentences: [], scores: [] };
    var k = Math.min(opts.sentences || 3, sentences.length);
    var method = opts.method || 'hybrid';
    var tfidfScores = sentenceScoresTfidf(sentences);
    var rankScores = textRankScores(sentences);
    var maxT = Math.max.apply(null, tfidfScores.concat([1e-9]));
    var maxR = Math.max.apply(null, rankScores.concat([1e-9]));
    var combined = sentences.map(function (_, i) {
      if (method === 'tfidf') return tfidfScores[i];
      if (method === 'textrank') return rankScores[i];
      return 0.5 * tfidfScores[i] / maxT + 0.5 * rankScores[i] / maxR;
    });
    var ranked = sentences.map(function (sent, i) {
      return { index: i, sentence: sent, score: combined[i] };
    });
    var chosen = topK(ranked, k).sort(function (a, b) { return a.index - b.index; });
    return {
      summary: chosen.map(function (c) { return c.sentence; }).join(''),
      sentences: chosen,
      scores: combined,
      method: method,
      compressionRatio: text.length ? chosen.reduce(function (s, c) { return s + c.sentence.length; }, 0) / text.length : 0
    };
  }

  /* ============================================================
   * 13. 關鍵字抽取：TF-IDF + RAKE-lite
   * ============================================================ */

  function extractKeywords(text, k, opts) {
    opts = opts || {};
    k = k || 8;
    var toks = removeStopwords(tokenize(text, { keepPunct: false }))
      .filter(function (t) { return t.length >= 2; });
    var tf = freqMap(toks);
    // 以內建語料 idf 作為背景權重
    var model = createTfidf(CORPUS);
    var scored = Object.keys(tf).map(function (term) {
      var idfWeight = model.idf[term] != null ? model.idf[term] : Math.log(CORPUS.length) + 1;
      return { keyword: term, score: tf[term] * idfWeight, count: tf[term], source: 'tfidf' };
    });
    return topK(scored, k);
  }

  // RAKE：以停用字/標點切候選詞組，詞分 = degree / frequency
  function rakeKeywords(text, k) {
    k = k || 8;
    var s = String(text || '');
    var phrases = [];
    splitSentences(s).forEach(function (sent) {
      var toks = tokenize(sent, { keepPunct: false });
      var current = [];
      toks.forEach(function (tok) {
        if (isStopword(tok) || tok.length === 1 && !isCJK(tok)) {
          if (current.length) phrases.push(current);
          current = [];
        } else {
          current.push(tok);
        }
      });
      if (current.length) phrases.push(current);
    });
    var freq = {}, degree = {};
    phrases.forEach(function (phrase) {
      phrase.forEach(function (word) {
        freq[word] = (freq[word] || 0) + 1;
        degree[word] = (degree[word] || 0) + (phrase.length - 1);
      });
    });
    var wordScore = {};
    for (var w in freq) wordScore[w] = (degree[w] + freq[w]) / freq[w];
    var phraseScores = phrases.map(function (phrase) {
      return {
        keyword: phrase.join(''),
        score: sum(phrase.map(function (w) { return wordScore[w] || 0; })),
        source: 'rake'
      };
    });
    // 去重保留最高分
    var best = {};
    phraseScores.forEach(function (p) {
      if (!best[p.keyword] || p.score > best[p.keyword].score) best[p.keyword] = p;
    });
    return topK(Object.keys(best).map(function (key) { return best[key]; }), k);
  }

  /* ============================================================
   * 14. 可讀性 / 文本統計 / 語言偵測
   * ============================================================ */

  function countSyllables(word) {
    var w = String(word).toLowerCase().replace(/[^a-z]/g, '');
    if (!w) return 0;
    if (w.length <= 3) return 1;
    w = w.replace(/(?:[^laeiouy]e|ed|es)$/, '');
    var groups = w.match(/[aeiouy]{1,2}/g);
    return Math.max(1, groups ? groups.length : 1);
  }

  function textStats(text) {
    var s = String(text || '');
    var sentences = splitSentences(s);
    var toks = tokenize(s, { keepPunct: false });
    var enWords = toks.filter(function (t) { return /^[A-Za-z]+$/.test(t); });
    var zhChars = countWhere(s, isCJK);
    var syllables = sum(enWords.map(countSyllables));
    var uniqueToks = unique(toks);
    var flesch = null, fleschGrade = null;
    if (enWords.length >= 5 && sentences.length) {
      var wordsPerSentence = enWords.length / sentences.length;
      var syllPerWord = syllables / enWords.length;
      flesch = 206.835 - 1.015 * wordsPerSentence - 84.6 * syllPerWord;
      fleschGrade = 0.39 * wordsPerSentence + 11.8 * syllPerWord - 15.59;
    }
    var avgSentenceLen = sentences.length ? s.length / sentences.length : 0;
    var difficultyZh = avgSentenceLen < 20 ? '容易' : (avgSentenceLen < 40 ? '中等' : '較難');
    return {
      chars: s.length,
      charsNoSpace: s.replace(/\s/g, '').length,
      zhChars: zhChars,
      words: toks.length,
      uniqueWords: uniqueToks.length,
      typeTokenRatio: toks.length ? uniqueToks.length / toks.length : 0,
      sentences: sentences.length,
      paragraphs: splitParagraphs(s).length,
      avgSentenceLength: avgSentenceLen,
      avgWordLength: toks.length ? mean(toks.map(function (t) { return t.length; })) : 0,
      syllables: syllables,
      fleschReadingEase: flesch,
      fleschKincaidGrade: fleschGrade,
      difficultyZh: difficultyZh,
      readingTimeMinutes: Math.max(0.1, (zhChars / 400) + (enWords.length / 200)),
      note: '可讀性為啟發式估計（示意）'
    };
  }

  function detectLanguage(text) {
    var s = String(text || '');
    var counts = {
      han: countWhere(s, isCJK),
      kana: countWhere(s, isKana),
      hangul: countWhere(s, isHangul),
      latin: countWhere(s, isLatin),
      digit: countWhere(s, isDigitCh)
    };
    var total = counts.han + counts.kana + counts.hangul + counts.latin || 1;
    var ratios = {
      han: counts.han / total, kana: counts.kana / total,
      hangul: counts.hangul / total, latin: counts.latin / total
    };
    var lang, label;
    if (counts.kana > 0 && ratios.kana > 0.05) { lang = 'ja'; label = '日文'; }
    else if (counts.hangul > 0 && ratios.hangul > 0.1) { lang = 'ko'; label = '韓文'; }
    else if (ratios.han >= ratios.latin && counts.han > 0) { lang = 'zh'; label = '中文'; }
    else if (counts.latin > 0) { lang = 'en'; label = '英文/拉丁字母'; }
    else { lang = 'unknown'; label = '未知'; }
    var confidence = Math.max(ratios.han, ratios.kana, ratios.hangul, ratios.latin);
    return { language: lang, label: label, confidence: confidence, counts: counts, ratios: ratios };
  }

  /* ============================================================
   * 15. POS 標註 lite（詞典 + 規則）與 NER lite
   * ============================================================ */

  function tagPOS(text) {
    var toks = tokenize(text, { keepPunct: true });
    return toks.map(function (tok, i) {
      var tag = null;
      if (/^[，。！？、；：「」『』（）,.!?;:]$/.test(tok)) tag = '標點';
      else if (/^\d+(\.\d+)?$/.test(tok)) tag = '數詞';
      else if (POS_ZH[tok]) tag = POS_ZH[tok];
      else if (PLACES_ZH.indexOf(tok) >= 0 || PERSONS_ZH.indexOf(tok) >= 0) tag = '專有名詞';
      else if (ZH_DICT_SET[tok]) {
        // 詞典詞預設名詞，少數詞尾規則修正
        if (/(的|地)$/.test(tok)) tag = '形容詞';
        else tag = '名詞';
      } else if (/^[A-Za-z]+$/.test(tok)) {
        var lower = tok.toLowerCase();
        if (EN_STOP_SET[lower]) tag = '功能詞';
        else if (/ly$/.test(lower)) tag = '副詞';
        else if (/ing$/.test(lower)) tag = '動詞';
        else if (/ed$/.test(lower)) tag = '動詞';
        else if (/(ous|ful|ive|al|ic|able)$/.test(lower)) tag = '形容詞';
        else if (/(tion|sion|ness|ment|ity)$/.test(lower)) tag = '名詞';
        else if (/^[A-Z]/.test(tok) && i > 0) tag = '專有名詞';
        else tag = '名詞';
      } else if (isCJK(tok[0])) {
        // 單字規則：常見動詞字 / 形容詞字
        if ('去來吃喝看聽說走跑買賣給讓使'.indexOf(tok) >= 0) tag = '動詞';
        else if ('好大中小美醜快慢高低新舊'.indexOf(tok) >= 0) tag = '形容詞';
        else tag = '名詞';
      } else tag = '其他';
      return { token: tok, tag: tag };
    });
  }

  function namedEntities(text) {
    var all = extractEntities(text);
    return all.filter(function (e) {
      return e.type === 'place' || e.type === 'person' || e.type === 'date' || e.type === 'money';
    });
  }

  /* ============================================================
   * 16. LDA 主題模型-lite：Gibbs 採樣簡化版（示意/教學）
   * ============================================================ */

  function trainLDA(docs, opts) {
    opts = opts || {};
    var K = opts.topics || 4;
    var iterations = opts.iterations || 120;
    var alpha = opts.alpha || 0.1;
    var beta = opts.beta || 0.01;
    var rng = makeRng(opts.seed == null ? 5 : opts.seed);
    var sequences = corpusTokenSequences(docs || CORPUS)
      .map(function (seq) { return seq.filter(function (t) { return t.length >= 2; }); });
    var freq = {};
    sequences.forEach(function (seq) {
      seq.forEach(function (t) { freq[t] = (freq[t] || 0) + 1; });
    });
    var vocab = Object.keys(freq).filter(function (t) { return freq[t] >= 2; })
      .sort(function (a, b) { return freq[b] - freq[a]; }).slice(0, 180);
    var vocabIndex = {};
    vocab.forEach(function (w, i) { vocabIndex[w] = i; });
    var V = vocab.length;
    var D = sequences.length;
    var docWordIds = sequences.map(function (seq) {
      return seq.map(function (t) { return vocabIndex[t]; })
        .filter(function (id) { return id != null; });
    });
    // 計數器：nd[d][k], nw[k][v], nk[k]
    var nd = docWordIds.map(function () { return new Array(K).fill(0); });
    var nw = [];
    for (var k0 = 0; k0 < K; k0++) nw.push(new Array(V).fill(0));
    var nk = new Array(K).fill(0);
    var assignments = docWordIds.map(function (ids, d) {
      return ids.map(function (wid) {
        var topic = Math.floor(rng() * K);
        nd[d][topic]++; nw[topic][wid]++; nk[topic]++;
        return topic;
      });
    });
    var logLikelihoodHistory = [];
    for (var iter = 0; iter < iterations; iter++) {
      for (var d = 0; d < D; d++) {
        var ids = docWordIds[d];
        for (var pos = 0; pos < ids.length; pos++) {
          var wid = ids[pos];
          var oldTopic = assignments[d][pos];
          nd[d][oldTopic]--; nw[oldTopic][wid]--; nk[oldTopic]--;
          var probs = new Array(K);
          var docLen = ids.length;
          for (var k = 0; k < K; k++) {
            probs[k] = ((nd[d][k] + alpha) / (docLen - 1 + K * alpha)) *
              ((nw[k][wid] + beta) / (nk[k] + V * beta));
          }
          var newTopic = weightedIndex(probs, rng);
          assignments[d][pos] = newTopic;
          nd[d][newTopic]++; nw[newTopic][wid]++; nk[newTopic]++;
        }
      }
      if (iter % 20 === 0 || iter === iterations - 1) {
        // 粗略 log-likelihood 監控（教學用）
        var ll = 0;
        for (var d2 = 0; d2 < D; d2++) {
          docWordIds[d2].forEach(function (wid2, pos2) {
            var t = assignments[d2][pos2];
            ll += Math.log((nw[t][wid2] + beta) / (nk[t] + V * beta));
          });
        }
        logLikelihoodHistory.push(ll);
      }
    }
    // theta：文件-主題分佈；phi：主題-詞分佈
    var theta = nd.map(function (row, d) {
      var denom = docWordIds[d].length + K * alpha;
      return row.map(function (c) { return (c + alpha) / denom; });
    });
    var phi = nw.map(function (row, k) {
      var denom = nk[k] + V * beta;
      return row.map(function (c) { return (c + beta) / denom; });
    });
    function topWords(topic, count) {
      var scored = vocab.map(function (w, i) {
        return { word: w, score: phi[topic][i] };
      });
      return topK(scored, count || 8);
    }
    var topics = [];
    for (var t2 = 0; t2 < K; t2++) {
      topics.push({ topic: t2, topWords: topWords(t2, opts.topWords || 8) });
    }
    function inferTopic(text) {
      var toks = removeStopwords(tokenize(text, { keepPunct: false }));
      var scores = new Array(K).fill(0);
      toks.forEach(function (tok) {
        var wid = vocabIndex[tok];
        if (wid == null) return;
        for (var k = 0; k < K; k++) scores[k] += Math.log(phi[k][wid] + 1e-12);
      });
      var best = 0;
      scores.forEach(function (s, k) { if (s > scores[best]) best = k; });
      return { topic: best, scores: scores, topWords: topics[best].topWords };
    }
    return {
      topics: topics, theta: theta, phi: phi, vocab: vocab,
      topWords: topWords, inferTopic: inferTopic,
      logLikelihoodHistory: logLikelihoodHistory,
      note: 'LDA Gibbs 採樣簡化版（示意/教學），小語料主題僅供概念演示'
    };
  }

  /* ============================================================
   * 17. 拼字校正：編輯距離 + 詞典建議
   * ============================================================ */

  function editDistance(a, b) {
    var s = String(a), t = String(b);
    var m = s.length, n = t.length;
    if (m === 0) return n;
    if (n === 0) return m;
    var prev = [];
    for (var j = 0; j <= n; j++) prev[j] = j;
    for (var i = 1; i <= m; i++) {
      var cur = [i];
      for (var j2 = 1; j2 <= n; j2++) {
        var cost = s[i - 1] === t[j2 - 1] ? 0 : 1;
        cur[j2] = Math.min(prev[j2] + 1, cur[j2 - 1] + 1, prev[j2 - 1] + cost);
        // Damerau：相鄰交換
        if (i > 1 && j2 > 1 && s[i - 1] === t[j2 - 2] && s[i - 2] === t[j2 - 1]) {
          cur[j2] = Math.min(cur[j2], prev[j2 - 2] + 1);
        }
      }
      prev = cur;
    }
    return prev[n];
  }

  function stringSimilarity(a, b) {
    var maxLen = Math.max(String(a).length, String(b).length);
    if (maxLen === 0) return 1;
    return 1 - editDistance(a, b) / maxLen;
  }

  function longestCommonSubsequence(a, b) {
    var s = String(a), t = String(b);
    var dp = [];
    for (var i = 0; i <= s.length; i++) dp.push(new Array(t.length + 1).fill(0));
    for (var x = 1; x <= s.length; x++) {
      for (var y = 1; y <= t.length; y++) {
        dp[x][y] = s[x - 1] === t[y - 1]
          ? dp[x - 1][y - 1] + 1
          : Math.max(dp[x - 1][y], dp[x][y - 1]);
      }
    }
    // 回溯
    var out = [], i2 = s.length, j2 = t.length;
    while (i2 > 0 && j2 > 0) {
      if (s[i2 - 1] === t[j2 - 1]) { out.unshift(s[i2 - 1]); i2--; j2--; }
      else if (dp[i2 - 1][j2] >= dp[i2][j2 - 1]) i2--;
      else j2--;
    }
    return { length: dp[s.length][t.length], subsequence: out.join('') };
  }

  var EN_WORDLIST = [
    'the', 'of', 'and', 'a', 'to', 'in', 'is', 'you', 'that', 'it', 'he', 'was', 'for', 'on', 'are', 'as', 'with',
    'his', 'they', 'i', 'at', 'be', 'this', 'have', 'from', 'or', 'one', 'had', 'by', 'word', 'but', 'not', 'what',
    'all', 'were', 'we', 'when', 'your', 'can', 'said', 'there', 'use', 'an', 'each', 'which', 'she', 'do', 'how',
    'their', 'will', 'up', 'other', 'about', 'out', 'many', 'then', 'them', 'these', 'so', 'some', 'her', 'would',
    'make', 'like', 'him', 'into', 'time', 'has', 'look', 'two', 'more', 'write', 'go', 'see', 'number', 'no', 'way',
    'could', 'people', 'my', 'than', 'first', 'water', 'been', 'call', 'who', 'oil', 'its', 'now', 'find', 'long',
    'down', 'day', 'did', 'get', 'come', 'made', 'may', 'part', 'taiwan', 'taipei', 'whisky', 'whiskey', 'computer',
    'science', 'language', 'natural', 'processing', 'machine', 'learning', 'neural', 'network', 'data', 'model',
    'training', 'text', 'word', 'sentence', 'document', 'search', 'engine', 'sentiment', 'analysis', 'topic',
    'beautiful', 'delicious', 'friendly', 'mountain', 'travel', 'culture', 'history', 'music', 'food', 'tea',
    'coffee', 'night', 'market', 'bubble', 'island', 'ocean', 'forest', 'river', 'temple', 'festival', 'happy',
    'receive', 'separate', 'occurred', 'accommodate', 'necessary', 'environment', 'government', 'knowledge',
    'algorithm', 'programming', 'software', 'hardware', 'internet', 'browser', 'database', 'security', 'privacy'
  ];

  function suggestSpelling(word, k, dictionary) {
    k = k || 5;
    var w = String(word || '').toLowerCase();
    var dict = dictionary || EN_WORDLIST;
    // 納入語料英文詞
    if (!dictionary) {
      var extra = {};
      CORPUS.forEach(function (d) {
        tokenizeEnglish(d.text, { keepPunct: false }).forEach(function (t) {
          if (/^[a-z]+$/.test(t)) extra[t] = true;
        });
      });
      dict = unique(dict.concat(Object.keys(extra)));
    }
    if (dict.indexOf(w) >= 0) {
      return [{ word: w, distance: 0, score: 1 }];
    }
    var scored = dict.map(function (candidate) {
      var dist = editDistance(w, candidate);
      return { word: candidate, distance: dist, score: stringSimilarity(w, candidate) };
    }).filter(function (s) { return s.distance <= Math.max(2, Math.floor(w.length / 3)); });
    scored.sort(function (a, b) {
      if (a.distance !== b.distance) return a.distance - b.distance;
      return b.score - a.score;
    });
    return scored.slice(0, k);
  }

  function correctText(text) {
    return String(text || '').replace(/[A-Za-z]+/g, function (word) {
      var lower = word.toLowerCase();
      if (EN_WORDLIST.indexOf(lower) >= 0 || lower.length <= 2) return word;
      var suggestions = suggestSpelling(lower, 1);
      if (suggestions.length && suggestions[0].distance <= 2) {
        var fixed = suggestions[0].word;
        return /^[A-Z]/.test(word) ? fixed[0].toUpperCase() + fixed.slice(1) : fixed;
      }
      return word;
    });
  }

  /* ============================================================
   * 18. 搭配詞 / 共現統計 / Zipf / SimHash / 群集
   * ============================================================ */

  function collocations(text, k) {
    k = k || 10;
    var toks = removeStopwords(tokenize(text, { keepPunct: false }));
    var unigram = freqMap(toks);
    var bigram = {};
    for (var i = 0; i + 1 < toks.length; i++) {
      var key = toks[i] + ' ' + toks[i + 1];
      bigram[key] = (bigram[key] || 0) + 1;
    }
    var N = toks.length || 1;
    var scored = Object.keys(bigram).map(function (key) {
      var parts = key.split(' ');
      var pxy = bigram[key] / N;
      var px = (unigram[parts[0]] || 0) / N;
      var py = (unigram[parts[1]] || 0) / N;
      var pmi = Math.log2(pxy / (px * py) + 1e-12);
      return { phrase: key, count: bigram[key], pmi: pmi, score: pmi * Math.log2(bigram[key] + 1) };
    });
    return topK(scored, k);
  }

  function ngramFrequencies(text, n, k) {
    var toks = tokenize(text, { keepPunct: false });
    var grams = wordNgrams(toks, n || 2);
    return sortedFreq(grams).slice(0, k || 10)
      .map(function (f) { return { ngram: f.token, count: f.count }; });
  }

  function zipfAnalysis(text) {
    var toks = removeStopwords(tokenize(text, { keepPunct: false }));
    var freqs = sortedFreq(toks);
    return freqs.slice(0, 30).map(function (f, i) {
      return { rank: i + 1, token: f.token, count: f.count, rankTimesFreq: (i + 1) * f.count };
    });
  }

  function vocabStats(docs) {
    var all = [];
    (docs || CORPUS).forEach(function (d) {
      all = all.concat(docTokens(d));
    });
    var freqs = sortedFreq(all);
    return {
      totalTokens: all.length,
      vocabSize: freqs.length,
      hapaxCount: freqs.filter(function (f) { return f.count === 1; }).length,
      topWords: freqs.slice(0, 20)
    };
  }

  // SimHash：近重複文件指紋（64-bit 以兩個 32-bit 表示）
  function simHash(text) {
    var toks = docTokens(text);
    var weights = new Array(64).fill(0);
    var tf = freqMap(toks);
    for (var tok in tf) {
      var h1 = hashString(tok);
      var h2 = hashString(tok + '#2');
      for (var bit = 0; bit < 32; bit++) {
        weights[bit] += ((h1 >>> bit) & 1) ? tf[tok] : -tf[tok];
        weights[bit + 32] += ((h2 >>> bit) & 1) ? tf[tok] : -tf[tok];
      }
    }
    var bits = weights.map(function (w) { return w > 0 ? '1' : '0'; }).join('');
    return bits;
  }

  function hammingDistance(a, b) {
    var n = Math.min(a.length, b.length), dist = 0;
    for (var i = 0; i < n; i++) if (a[i] !== b[i]) dist++;
    return dist + Math.abs(a.length - b.length);
  }

  function documentSimilarity(textA, textB) {
    var model = createTfidf([{ text: textA }, { text: textB }]);
    var cosineSim = sparseCosine(model.docVectors[0], model.docVectors[1]);
    var setA = {}, setB = {};
    docTokens(textA).forEach(function (t) { setA[t] = true; });
    docTokens(textB).forEach(function (t) { setB[t] = true; });
    var inter = 0, union = 0;
    for (var k in setA) { union++; if (setB[k]) inter++; }
    for (var k2 in setB) if (!setA[k2]) union++;
    return {
      cosine: cosineSim,
      jaccard: union ? inter / union : 0,
      simHashDistance: hammingDistance(simHash(textA), simHash(textB))
    };
  }

  // K-means 群集（TF-IDF 稠密向量，播種初始化）教學版
  function clusterDocuments(docs, k, opts) {
    opts = opts || {};
    k = k || 3;
    var rng = makeRng(opts.seed == null ? 9 : opts.seed);
    var model = createTfidf(docs);
    var vectors = docs.map(function (d) { return model.denseVector(d.text || d); });
    var dim = model.vocab.length;
    var indices = shuffle(docs.map(function (_, i) { return i; }), rng);
    var centroids = indices.slice(0, k).map(function (i) { return vectors[i].slice(); });
    var assignments = new Array(docs.length).fill(0);
    for (var iter = 0; iter < (opts.iterations || 30); iter++) {
      var changed = false;
      vectors.forEach(function (vec, i) {
        var best = 0, bestScore = -Infinity;
        centroids.forEach(function (cent, c) {
          var score = cosine(vec, cent);
          if (score > bestScore) { bestScore = score; best = c; }
        });
        if (assignments[i] !== best) changed = true;
        assignments[i] = best;
      });
      // 更新中心
      var newCentroids = centroids.map(function () { return new Array(dim).fill(0); });
      var counts = new Array(k).fill(0);
      vectors.forEach(function (vec, i) {
        counts[assignments[i]]++;
        for (var d = 0; d < dim; d++) newCentroids[assignments[i]][d] += vec[d];
      });
      centroids = newCentroids.map(function (cent, c) {
        if (!counts[c]) return centroids[c];
        return normalizeVec(cent.map(function (x) { return x / counts[c]; }));
      });
      if (!changed) break;
    }
    var clusters = [];
    for (var c2 = 0; c2 < k; c2++) {
      var members = [];
      assignments.forEach(function (a, i) {
        if (a === c2) members.push({ index: i, id: docs[i].id || String(i), title: docs[i].title || '' });
      });
      // 群集代表詞：中心向量最高維度
      var topTerms = centroids[c2]
        .map(function (w, idx) { return { term: model.vocab[idx], weight: w }; })
        .sort(function (a, b) { return b.weight - a.weight; }).slice(0, 5);
      clusters.push({ cluster: c2, members: members, topTerms: topTerms });
    }
    return { clusters: clusters, assignments: assignments, note: 'K-means 教學示意' };
  }

  /* ============================================================
   * 19. 進階應用：查詢擴展 / 字典翻譯 / KWIC / 問答 / ROUGE
   * ============================================================ */

  function expandQuery(query) {
    var toks = tokenize(query, { keepPunct: false });
    var expanded = toks.slice();
    toks.forEach(function (tok) {
      var syns = SYNONYMS[tok] || SYNONYMS[tok.toLowerCase()];
      if (syns) expanded = expanded.concat(syns);
      if (ZH_EN_DICT[tok]) expanded.push(ZH_EN_DICT[tok]);
    });
    return { original: toks, expanded: unique(expanded) };
  }

  function synonymsOf(word) {
    return (SYNONYMS[word] || SYNONYMS[String(word).toLowerCase()] || []).slice();
  }

  // 字典式翻譯 lite：分詞後逐詞查表，未知詞保留原文（教學示意）
  function translateLite(text, direction) {
    direction = direction || 'zh-en';
    if (direction === 'en-zh') {
      var reverse = {};
      for (var zh in ZH_EN_DICT) reverse[ZH_EN_DICT[zh].toLowerCase()] = zh;
      return tokenizeEnglish(text, { keepPunct: false }).map(function (tok) {
        return reverse[tok] || tok;
      }).join('');
    }
    return segmentZh(text, { keepPunct: false }).map(function (tok) {
      return ZH_EN_DICT[tok] || tok;
    }).join(' ');
  }

  // KWIC 上下文檢索：找出關鍵字在語料中的左右文脈
  function concordance(keyword, docs, contextChars) {
    contextChars = contextChars || 18;
    var results = [];
    (docs || CORPUS).forEach(function (doc) {
      var text = typeof doc === 'string' ? doc : doc.text;
      var idx = text.indexOf(keyword);
      while (idx >= 0) {
        results.push({
          docId: doc.id || null, title: doc.title || '',
          left: text.slice(Math.max(0, idx - contextChars), idx),
          keyword: keyword,
          right: text.slice(idx + keyword.length, idx + keyword.length + contextChars)
        });
        idx = text.indexOf(keyword, idx + keyword.length);
      }
    });
    return results;
  }

  // 模糊搜尋：編輯距離容錯的文件檢索
  function fuzzySearch(query, docs, k) {
    docs = docs || CORPUS;
    k = k || 5;
    var qToks = docTokens(query);
    var scored = docs.map(function (doc, i) {
      var dToks = unique(docTokens(doc));
      var score = 0;
      qToks.forEach(function (qt) {
        var best = 0;
        dToks.forEach(function (dt) {
          var sim = dt === qt ? 1 : stringSimilarity(qt, dt);
          if (sim > best) best = sim;
        });
        score += best;
      });
      return { index: i, id: doc.id || String(i), title: doc.title || '', doc: doc,
        score: qToks.length ? score / qToks.length : 0 };
    });
    return topK(scored.filter(function (s) { return s.score > 0.3; }), k);
  }

  // 抽取式問答 lite：在語料中找最相關句子作為答案（教學示意）
  function answerQuestion(question, docs) {
    var hits = createSearchEngine(docs || CORPUS).search(question, 3, 'hybrid');
    if (!hits.length) {
      return { answer: '在內建語料中找不到相關內容（示意）。', sources: [], confidence: 0 };
    }
    var bestDoc = hits[0].doc;
    var sentences = splitSentences(bestDoc.text);
    var qToks = removeStopwords(tokenize(question, { keepPunct: false }));
    var bestSentence = sentences[0], bestScore = -1;
    sentences.forEach(function (sent) {
      var sToks = tokenize(sent, { keepPunct: false });
      var overlap = qToks.filter(function (t) { return sToks.indexOf(t) >= 0; }).length;
      var score = qToks.length ? overlap / qToks.length : 0;
      if (score > bestScore) { bestScore = score; bestSentence = sent; }
    });
    return {
      answer: bestSentence,
      sources: hits.map(function (h) { return { id: h.id, title: h.title, score: h.score }; }),
      confidence: hits[0].score,
      note: '抽取式問答教學示意，答案來自內建語料'
    };
  }

  // ROUGE-lite：摘要評估（unigram / bigram 重疊 F1）
  function rougeScore(candidate, reference) {
    function ngramSet(text, n) {
      var toks = tokenize(text, { keepPunct: false });
      var grams = n === 1 ? toks : wordNgrams(toks, n);
      return freqMap(grams);
    }
    function rougeN(n) {
      var cand = ngramSet(candidate, n);
      var ref = ngramSet(reference, n);
      var overlap = 0, candTotal = 0, refTotal = 0;
      for (var k in cand) {
        candTotal += cand[k];
        overlap += Math.min(cand[k], ref[k] || 0);
      }
      for (var k2 in ref) refTotal += ref[k2];
      var precision = candTotal ? overlap / candTotal : 0;
      var recall = refTotal ? overlap / refTotal : 0;
      var f1 = precision + recall ? 2 * precision * recall / (precision + recall) : 0;
      return { precision: precision, recall: recall, f1: f1 };
    }
    return { rouge1: rougeN(1), rouge2: rougeN(2) };
  }

  // 同義詞改寫 lite（教學示意）
  function paraphraseLite(text, seed) {
    var rng = makeRng(seed == null ? 2 : seed);
    var toks = tokenize(text, { keepPunct: true });
    var changed = 0;
    var out = toks.map(function (tok) {
      var syns = SYNONYMS[tok];
      if (syns && rng() < 0.7) {
        changed++;
        return choice(syns, rng);
      }
      return tok;
    });
    return {
      text: out.join('').replace(/ ([，。！？,.!?])/g, '$1'),
      changedCount: changed,
      note: '同義詞替換教學示意，語意可能不完全等價'
    };
  }

  // 文字雲資料：詞頻轉字級權重
  function wordCloudData(text, k) {
    var toks = removeStopwords(tokenize(text, { keepPunct: false }))
      .filter(function (t) { return t.length >= 2; });
    var freqs = sortedFreq(toks).slice(0, k || 40);
    var max = freqs.length ? freqs[0].count : 1;
    return freqs.map(function (f) {
      return { word: f.token, count: f.count, weight: f.count / max };
    });
  }

  // 標題生成 lite：關鍵字 + 模板
  function generateTitle(text, seed) {
    var rng = makeRng(seed == null ? 4 : seed);
    var keywords = extractKeywords(text, 3).map(function (k) { return k.keyword; });
    var templates = [
      '探索{0}：{1}與{2}的故事',
      '{0}入門：認識{1}和{2}',
      '為什麼{0}重要？從{1}談起',
      '{0}、{1}與{2}：完整指南',
      '走進{0}的世界'
    ];
    var template = choice(templates, rng);
    return template
      .replace('{0}', keywords[0] || '主題')
      .replace('{1}', keywords[1] || '文化')
      .replace('{2}', keywords[2] || '生活');
  }

  /* ============================================================
   * 20. 匯出 API
   * ============================================================ */

  KOS.ai.NLP = {
    // 工具
    makeRng: makeRng,
    hashString: hashString,
    cosine: cosine,
    sparseCosine: sparseCosine,
    editDistance: editDistance,
    stringSimilarity: stringSimilarity,
    longestCommonSubsequence: longestCommonSubsequence,
    // 資料
    corpus: CORPUS,
    zhDictionary: ZH_DICT,
    zhStopwords: ZH_STOPWORDS,
    enStopwords: EN_STOPWORDS,
    labeledSamples: LABELED_SAMPLES,
    sentimentLexiconZh: SENTIMENT_ZH,
    sentimentLexiconEn: SENTIMENT_EN,
    // 分詞
    tokenize: tokenize,
    tokenizeEnglish: tokenizeEnglish,
    tokenizeZhChars: tokenizeZhChars,
    charNgrams: charNgrams,
    wordNgrams: wordNgrams,
    segmentZh: segmentZh,
    segmentZhForward: segmentZhForward,
    segmentZhBackward: segmentZhBackward,
    splitSentences: splitSentences,
    splitParagraphs: splitParagraphs,
    isStopword: isStopword,
    removeStopwords: removeStopwords,
    stem: stem,
    lemmatize: lemmatize,
    // BPE
    trainBPE: trainBPE,
    defaultBPE: defaultBPE,
    // 搜尋
    createTfidf: createTfidf,
    createBM25: createBM25,
    createSearchEngine: createSearchEngine,
    searchCorpus: searchCorpus,
    similarityMatrix: similarityMatrix,
    mostSimilarDocs: mostSimilarDocs,
    createTrie: createTrie,
    autocomplete: autocomplete,
    fuzzySearch: fuzzySearch,
    expandQuery: expandQuery,
    concordance: concordance,
    answerQuestion: answerQuestion,
    // 情感與分類
    analyzeSentiment: analyzeSentiment,
    sentimentTimeline: sentimentTimeline,
    trainNaiveBayes: trainNaiveBayes,
    evaluateClassifier: evaluateClassifier,
    builtinNaiveBayes: builtinNaiveBayes,
    classifySentimentNB: classifySentimentNB,
    // 生成與聊天
    trainMarkov: trainMarkov,
    generateFromCorpus: generateFromCorpus,
    detectIntent: detectIntent,
    createChatbot: createChatbot,
    intents: INTENTS.map(function (i) { return { name: i.name, label: i.label }; }),
    // 詞向量
    trainEmbeddings: trainEmbeddings,
    defaultEmbeddings: defaultEmbeddings,
    trainSkipGram: trainSkipGram,
    cooccurrenceMatrix: cooccurrenceMatrix,
    ppmiMatrix: ppmiMatrix,
    // 摘要與關鍵字
    summarize: summarize,
    textRankScores: textRankScores,
    extractKeywords: extractKeywords,
    rakeKeywords: rakeKeywords,
    wordCloudData: wordCloudData,
    generateTitle: generateTitle,
    rougeScore: rougeScore,
    paraphraseLite: paraphraseLite,
    // 分析
    textStats: textStats,
    detectLanguage: detectLanguage,
    extractEntities: extractEntities,
    namedEntities: namedEntities,
    parseZhNumber: parseZhNumber,
    tagPOS: tagPOS,
    collocations: collocations,
    ngramFrequencies: ngramFrequencies,
    zipfAnalysis: zipfAnalysis,
    vocabStats: vocabStats,
    simHash: simHash,
    hammingDistance: hammingDistance,
    documentSimilarity: documentSimilarity,
    clusterDocuments: clusterDocuments,
    // 主題與拼字
    trainLDA: trainLDA,
    suggestSpelling: suggestSpelling,
    correctText: correctText,
    synonymsOf: synonymsOf,
    translateLite: translateLite
  };
})();
