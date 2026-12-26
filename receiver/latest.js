'use strict';

const { latest } = require('./inbox');
const batch = latest();
console.log(batch ? JSON.stringify(batch, null, 2) : '收件箱里还没有题目或课本。');
