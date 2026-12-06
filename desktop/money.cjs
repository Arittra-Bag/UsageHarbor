"use strict";

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const precise = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
const money = value => (value > 0 && value < 0.01 ? precise : dollars).format(value || 0);

module.exports = { money };
