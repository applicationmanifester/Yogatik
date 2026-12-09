/**
 * yogatik-quant — Quantitative finance: Black-Scholes, Greeks, binomial trees, portfolio optimization, backtesting
 * Port of frontend/src/finance/*.js
 */

use ndarray::{Array1, Array2, Axis};
use ndarray_linalg::{Solve, Inverse, Eig};
use rand::Rng;
use rand_distr::{Normal, Distribution};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use statrs::distribution::{ContinuousCDF, Normal as StatNormal};
use thiserror::Error;

#[derive(Error, Debug)]
pub enum QuantError {
    #[error("Invalid input: {0}")]
    InvalidInput(String),
    #[error("Numerical error: {0}")]
    NumericalError(String),
    #[error("Matrix error: {0}")]
    MatrixError(String),
    #[error("Optimization failed: {0}")]
    OptimizationFailed(String),
}

pub type Result<T> = std::result::Result<T, QuantError>;

/// ============================================================================
/// BLACK-SCHOLES-MERTON OPTION PRICING
/// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum OptionType {
    Call,
    Put,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlackScholesInputs {
    pub spot: f64,           // S: Current stock price
    pub strike: f64,         // K: Strike price
    pub rate: f64,           // r: Risk-free rate (annualized, continuously compounded)
    pub vol: f64,            // σ: Volatility (annualized)
    pub time: f64,           // T: Time to expiry (years)
    pub div_yield: f64,      // q: Continuous dividend yield
    pub opt_type: OptionType,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlackScholesOutputs {
    pub price: f64,
    pub delta: f64,
    pub gamma: f64,
    pub theta: f64,
    pub vega: f64,
    pub rho: f64,
    pub vanna: f64,
    pub vomma: f64,
    pub charm: f64,
    pub color: f64,
    pub speed: f64,
    pub dual_delta: f64,
    pub dual_gamma: f64,
}

/// Cumulative normal distribution
fn ncdf(x: f64) -> f64 {
    let norm = StatNormal::new(0.0, 1.0).unwrap();
    norm.cdf(x)
}

/// Normal probability density function
fn npdf(x: f64) -> f64 {
    (-0.5 * x * x).exp() / (2.0 * std::f64::consts::PI).sqrt()
}

/// Black-Scholes with full Greeks
pub fn black_scholes(inputs: &BlackScholesInputs) -> Result<BlackScholesOutputs> {
    let BlackScholesInputs { spot, strike, rate, vol, time, div_yield, opt_type } = *inputs;

    if spot <= 0.0 || strike <= 0.0 || vol <= 0.0 || time <= 0.0 {
        return Err(QuantError::InvalidInput("All inputs must be positive".to_string()));
    }

    let sqrt_t = time.sqrt();
    let d1 = ((spot / strike).ln() + (rate - div_yield + 0.5 * vol * vol) * time) / (vol * sqrt_t);
    let d2 = d1 - vol * sqrt_t;

    let nd1 = ncdf(d1);
    let nd2 = ncdf(d2);
    let npdf_d1 = npdf(d1);

    let discount_div = (-div_yield * time).exp();
    let discount_rate = (-rate * time).exp();

    let (price, delta, theta_base) = match opt_type {
        OptionType::Call => {
            let price = spot * discount_div * nd1 - strike * discount_rate * nd2;
            let delta = discount_div * nd1;
            let theta = -(spot * npdf_d1 * vol * discount_div) / (2.0 * sqrt_t)
                - rate * strike * discount_rate * nd2
                + div_yield * spot * discount_div * nd1;
            (price, delta, theta)
        }
        OptionType::Put => {
            let price = strike * discount_rate * ncdf(-d2) - spot * discount_div * ncdf(-d1);
            let delta = -discount_div * ncdf(-d1);
            let theta = -(spot * npdf_d1 * vol * discount_div) / (2.0 * sqrt_t)
                + rate * strike * discount_rate * ncdf(-d2)
                - div_yield * spot * discount_div * ncdf(-d1);
            (price, delta, theta)
        }
    };

    // Second-order Greeks
    let gamma = discount_div * npdf_d1 / (spot * vol * sqrt_t);
    let vega = spot * discount_div * npdf_d1 * sqrt_t / 100.0; // Per 1% vol change

    let rho = match opt_type {
        OptionType::Call => strike * time * discount_rate * nd2 / 100.0,
        OptionType::Put => -strike * time * discount_rate * ncdf(-d2) / 100.0,
    };

    // Third-order Greeks
    let vanna = -discount_div * npdf_d1 * d2 / vol;
    let vomma = vega * d1 * d2 / vol;
    let charm = match opt_type {
        OptionType::Call => discount_div * (npdf_d1 * (rate - div_yield) / (vol * sqrt_t) - div_yield * nd1),
        OptionType::Put => discount_div * (npdf_d1 * (rate - div_yield) / (vol * sqrt_t) + div_yield * ncdf(-d1)),
    };
    let color = -discount_div * npdf_d1 / (2.0 * spot * time * vol * sqrt_t) * (2.0 * rate * time + 1.0 + d1 * (2.0 * rate * time - d2 * vol * sqrt_t) / (vol * sqrt_t));
    let speed = -gamma / spot * (d1 / (vol * sqrt_t) + 1.0);

    // Dual Greeks (wrt strike)
    let dual_delta = match opt_type {
        OptionType::Call => -discount_rate * nd2,
        OptionType::Put => discount_rate * ncdf(-d2),
    };
    let dual_gamma = discount_rate * npdf_d1 / (strike * vol * sqrt_t);

    Ok(BlackScholesOutputs {
        price,
        delta,
        gamma,
        theta: theta_base / 365.0, // Per day
        vega,
        rho,
        vanna,
        vomma,
        charm: charm / 365.0,
        color: color / 365.0,
        speed,
        dual_delta,
        dual_gamma,
    })
}

/// Implied volatility via bisection (robust, handles deep ITM/OTM)
pub fn implied_volatility(
    market_price: f64,
    spot: f64,
    strike: f64,
    rate: f64,
    time: f64,
    div_yield: f64,
    opt_type: OptionType,
) -> Result<f64> {
    if market_price <= 0.0 || spot <= 0.0 || strike <= 0.0 || time <= 0.0 {
        return Err(QuantError::InvalidInput("Invalid inputs for IV".to_string()));
    }

    // Intrinsic value bounds
    let intrinsic = match opt_type {
        OptionType::Call => (spot * (-div_yield * time).exp() - strike * (-rate * time).exp()).max(0.0),
        OptionType::Put => (strike * (-rate * time).exp() - spot * (-div_yield * time).exp()).max(0.0),
    };

    if market_price < intrinsic - 1e-10 {
        return Err(QuantError::InvalidInput("Price below intrinsic value".to_string()));
    }

    let mut vol_low = 1e-6;
    let mut vol_high = 5.0; // 500%
    let mut vol_mid = 0.2;

    for _ in 0..100 {
        let inputs = BlackScholesInputs {
            spot, strike, rate, vol: vol_mid, time, div_yield, opt_type,
        };
        let model_price = black_scholes(&inputs)?.price;

        if (model_price - market_price).abs() < 1e-8 {
            return Ok(vol_mid);
        }

        if model_price > market_price {
            vol_high = vol_mid;
        } else {
            vol_low = vol_mid;
        }
        vol_mid = (vol_low + vol_high) * 0.5;

        if vol_high - vol_low < 1e-10 {
            break;
        }
    }

    // Check if we found a valid vol
    let inputs = BlackScholesInputs {
        spot, strike, rate, vol: vol_mid, time, div_yield, opt_type,
    };
    let model_price = black_scholes(&inputs)?.price;

    if (model_price - market_price).abs() > 1e-6 {
        return Err(QuantError::NumericalError("IV did not converge".to_string()));
    }

    Ok(vol_mid)
}

/// ============================================================================
/// AMERICAN OPTIONS: COX-ROSS-RUBINSTEIN BINOMIAL TREE
/// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BinomialTreeInputs {
    pub spot: f64,
    pub strike: f64,
    pub rate: f64,
    pub vol: f64,
    pub time: f64,
    pub div_yield: f64,
    pub steps: usize,
    pub opt_type: OptionType,
}

pub fn binomial_tree_american(inputs: &BinomialTreeInputs) -> Result<f64> {
    let BinomialTreeInputs { spot, strike, rate, vol, time, div_yield, steps, opt_type } = *inputs;

    if steps == 0 || time <= 0.0 || vol <= 0.0 || spot <= 0.0 || strike <= 0.0 {
        return Err(QuantError::InvalidInput("Invalid binomial tree inputs".to_string()));
    }

    let dt = time / steps as f64;
    let u = (vol * dt.sqrt()).exp();
    let d = 1.0 / u;
    let disc = (-rate * dt).exp();
    let p = ((rate - div_yield) * dt).exp() - d;
    let p = p / (u - d);

    if p <= 0.0 || p >= 1.0 {
        return Err(QuantError::NumericalError("Invalid risk-neutral probability".to_string()));
    }

    // Asset prices at maturity
    let mut asset_prices = vec![0.0; steps + 1];
    for i in 0..=steps {
        asset_prices[i] = spot * u.powi(i as i32) * d.powi((steps - i) as i32);
    }

    // Option values at maturity
    let mut values = vec![0.0; steps + 1];
    for i in 0..=steps {
        values[i] = match opt_type {
            OptionType::Call => (asset_prices[i] - strike).max(0.0),
            OptionType::Put => (strike - asset_prices[i]).max(0.0),
        };
    }

    // Backward induction
    for step in (0..steps).rev() {
        for i in 0..=step {
            let hold = disc * (p * values[i + 1] + (1.0 - p) * values[i]);
            let exercise = match opt_type {
                OptionType::Call => (asset_prices[i] - strike).max(0.0),
                OptionType::Put => (strike - asset_prices[i]).max(0.0),
            };
            values[i] = hold.max(exercise);
            asset_prices[i] = asset_prices[i] / u; // Move back one step
        }
    }

    Ok(values[0])
}

/// ============================================================================
/// PORTFOLIO OPTIMIZATION
/// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortfolioInputs {
    pub returns: Array2<f64>,      // n_assets x n_periods (periodic returns)
    pub risk_free: f64,            // Annualized risk-free rate
    pub target_return: Option<f64>, // Target portfolio return (annualized)
    pub long_only: bool,           // No short selling
    pub max_weight: Option<f64>,   // Max weight per asset
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortfolioOutputs {
    pub weights: Array1<f64>,
    pub expected_return: f64,
    pub volatility: f64,
    pub sharpe_ratio: f64,
    pub sortino_ratio: f64,
    pub max_drawdown: f64,
    pub cvar_95: f64,              // Conditional VaR at 95%
    pub efficient_frontier: Vec<(f64, f64)>, // (vol, return) points
}

pub fn optimize_portfolio(inputs: &PortfolioInputs) -> Result<PortfolioOutputs> {
    let n = inputs.returns.nrows();
    if n == 0 {
        return Err(QuantError::InvalidInput("No assets provided".to_string()));
    }

    // Mean returns and covariance
    let mean_returns = inputs.returns.mean_axis(Axis(1)).unwrap();
    let cov = covariance_matrix(&inputs.returns)?;

    // Annualize (assuming daily returns)
    let periods_per_year = 252.0;
    let mean_annual = &mean_returns * periods_per_year;
    let cov_annual = &cov * periods_per_year;

    // 1. Global Minimum Variance Portfolio
    let ones = Array1::ones(n);
    let cov_inv = cov_annual.inv().map_err(|_| QuantError::MatrixError("Covariance not invertible".to_string()))?;
    let gmvp_weights = (&cov_inv * &ones) / (&ones.t() * &cov_inv * &ones)[0];
    let gmvp_ret = gm_weights_t_mul(&gmvp_weights, &mean_annual);
    let gmvp_vol = (gm_weights_t_mul(&gmvp_weights, &(&cov_annual * &gmvp_weights))).sqrt();

    // 2. Tangency (Max Sharpe) Portfolio
    let excess_returns = &mean_annual - inputs.risk_free;
    let tangency_weights = &cov_inv * &excess_returns;
    let tangency_sum = tangency_weights.sum();
    let tangency_weights = if tangency_sum != 0.0 { &tangency_weights / tangency_sum } else { gmvp_weights.clone() };
    let tangency_ret = tangency_weights_t_mul(&tangency_weights, &mean_annual);
    let tangency_vol = (tangency_weights_t_mul(&tangency_weights, &(&cov_annual * &tangency_weights))).sqrt();
    let tangency_sharpe = (tangency_ret - inputs.risk_free) / tangency_vol;

    // 3. Risk Parity
    let rp_weights = risk_parity_weights(&cov_annual)?;

    // Select best based on objective
    let (weights, expected_return, volatility) = if let Some(target) = inputs.target_return {
        // Target return portfolio
        let a = ones.t().dot(&cov_inv).dot(&ones)[0];
        let b = ones.t().dot(&cov_inv).dot(&mean_annual)[0];
        let c = mean_annual.t().dot(&cov_inv).dot(&mean_annual)[0];
        let d = a * c - b * b;

        if d.abs() < 1e-12 {
            (tangency_weights, tangency_ret, tangency_vol)
        } else {
            let lambda1 = (c - b * target) / d;
            let lambda2 = (a * target - b) / d;
            let w = &cov_inv * (lambda1 * &ones + lambda2 * &mean_annual);
            let ret = w.t().dot(&mean_annual)[0];
            let vol = (w.t().dot(&(cov_annual * &w))[0]).sqrt();
            (w, ret, vol)
        }
    } else {
        // Default to tangency (max Sharpe)
        (tangency_weights, tangency_ret, tangency_vol)
    };

    // Apply constraints
    let mut weights = weights;
    if inputs.long_only {
        weights.mapv_inplace(|w| w.max(0.0));
        let sum = weights.sum();
        if sum > 0.0 { weights /= sum; }
    }
    if let Some(max_w) = inputs.max_weight {
        weights.mapv_inplace(|w| w.min(max_w));
        let sum = weights.sum();
        if sum > 0.0 { weights /= sum; }
    }

    // Risk metrics
    let port_returns = inputs.returns.t().dot(&weights);
    let sharpe = (weights.t().dot(&mean_annual)[0] - inputs.risk_free) / volatility;
    let sortino = sortino_ratio(&port_returns, inputs.risk_free / periods_per_year);
    let max_dd = max_drawdown(&port_returns);
    let cvar = cvar_95(&port_returns);

    // Efficient frontier
    let mut frontier = Vec::new();
    let min_ret = mean_annual.iter().cloned().fold(f64::INFINITY, f64::min);
    let max_ret = mean_annual.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    for target in (0..=20).map(|i| min_ret + (max_ret - min_ret) * i as f64 / 20.0) {
        let a = ones.t().dot(&cov_inv).dot(&ones)[0];
        let b = ones.t().dot(&cov_inv).dot(&mean_annual)[0];
        let c = mean_annual.t().dot(&cov_inv).dot(&mean_annual)[0];
        let d = a * c - b * b;

        if d.abs() > 1e-12 {
            let lambda1 = (c - b * target) / d;
            let lambda2 = (a * target - b) / d;
            let w = &cov_inv * (lambda1 * &ones + lambda2 * &mean_annual);
            let vol = (w.t().dot(&(cov_annual * &w))[0]).sqrt();
            frontier.push((vol, target));
        }
    }

    Ok(PortfolioOutputs {
        weights,
        expected_return,
        volatility,
        sharpe_ratio: sharpe,
        sortino_ratio: sortino,
        max_drawdown: max_dd,
        cvar_95: cvar,
        efficient_frontier: frontier,
    })
}

fn covariance_matrix(returns: &Array2<f64>) -> Result<Array2<f64>> {
    let n = returns.nrows();
    let t = returns.ncols() as f64;
    let means = returns.mean_axis(Axis(1)).unwrap();
    let mut centered = returns.clone();
    for i in 0..n {
        centered.row_mut(i).mapv_inplace(|v| v - means[i]);
    }
    let cov = centered.dot(&centered.t()) / (t - 1.0);
    Ok(cov)
}

fn gm_weights_t_mul(w: &Array1<f64>, m: &Array1<f64>) -> f64 {
    w.dot(m)
}

fn tangency_weights_t_mul(w: &Array1<f64>, m: &Array1<f64>) -> f64 {
    w.dot(m)
}

fn risk_parity_weights(cov: &Array2<f64>) -> Result<Array1<f64>> {
    let n = cov.nrows();
    let mut w = Array1::ones(n) / n as f64;

    for _ in 0..1000 {
        let mut w_new = Array1::zeros(n);
        let port_vol = (w.t().dot(&(cov * &w))[0]).sqrt();
        for i in 0..n {
            let mrc = (cov.row(i).dot(&w))[0] / port_vol; // Marginal risk contribution
            w_new[i] = 1.0 / (mrc * n as f64);
        }
        let sum = w_new.sum();
        if sum > 0.0 { w_new /= sum; }
        let diff = (&w_new - &w).mapv(|v| v.abs()).sum();
        w = w_new;
        if diff < 1e-8 { break; }
    }

    Ok(w)
}

fn sortino_ratio(returns: &Array1<f64>, risk_free_per_period: f64) -> f64 {
    let excess: Vec<f64> = returns.iter().map(|r| r - risk_free_per_period).collect();
    let downside: Vec<f64> = excess.iter().filter(|&&x| x < 0.0).cloned().collect();
    if downside.is_empty() { return f64::INFINITY; }
    let downside_var = downside.iter().map(|x| x * x).sum::<f64>() / downside.len() as f64;
    let mean_excess = excess.iter().sum::<f64>() / excess.len() as f64;
    mean_excess / downside_var.sqrt()
}

fn max_drawdown(returns: &Array1<f64>) -> f64 {
    let mut peak = 1.0;
    let mut max_dd = 0.0;
    let mut equity = 1.0;
    for r in returns {
        equity *= 1.0 + r;
        if equity > peak { peak = equity; }
        let dd = (peak - equity) / peak;
        if dd > max_dd { max_dd = dd; }
    }
    max_dd
}

fn cvar_95(returns: &Array1<f64>) -> f64 {
    let mut sorted: Vec<f64> = returns.iter().cloned().collect();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let idx = (0.05 * sorted.len() as f64).ceil() as usize;
    if idx == 0 { return sorted[0]; }
    sorted[..idx].iter().sum::<f64>() / idx as f64
}

/// ============================================================================
/// OPTION GREEKS IN TRADER UNITS
/// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TraderGreeks {
    pub delta: f64,           // Per 1% spot change
    pub gamma: f64,           // Per 1% spot change^2
    pub theta: f64,           // Per day
    pub vega: f64,            // Per 1% vol change
    pub rho: f64,             // Per 1% rate change
    pub vanna: f64,           // Delta per 1% vol
    pub vomma: f64,           // Vega per 1% vol
    pub charm: f64,           // Delta per day
    pub color: f64,           // Gamma per day
}

pub fn to_trader_units(greeks: &BlackScholesOutputs) -> TraderGreeks {
    TraderGreeks {
        delta: greeks.delta * 0.01,     // Per 1% spot
        gamma: greeks.gamma * 0.0001,   // Per 1% spot^2
        theta: greeks.theta,             // Already per day
        vega: greeks.vega,               // Already per 1% vol
        rho: greeks.rho,                 // Already per 1% rate
        vanna: greeks.vanna * 0.01,      // Delta per 1% vol
        vomma: greeks.vomma * 0.01,      // Vega per 1% vol
        charm: greeks.charm,             // Already per day
        color: greeks.color,             // Already per day
    }
}

/// ============================================================================
/// BACKTESTING ENGINE
/// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BacktestInputs {
    pub prices: Array2<f64>,       // n_assets x n_periods
    pub signals: Array2<f64>,      // n_assets x n_periods (1=long, -1=short, 0=flat)
    pub costs_bps: f64,            // Transaction costs in basis points
    pub initial_capital: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BacktestOutputs {
    pub equity_curve: Array1<f64>,
    pub returns: Array1<f64>,
    pub sharpe: f64,
    pub sortino: f64,
    pub max_drawdown: f64,
    pub cvar_95: f64,
    pub total_return: f64,
    pub annual_return: f64,
    pub annual_vol: f64,
    pub turnover: f64,
    pub hit_rate: f64,
    pub profit_factor: f64,
    pub calmar: f64,
    pub trade_count: usize,
    pub avg_trade: f64,
}

pub fn run_backtest(inputs: &BacktestInputs) -> Result<BacktestOutputs> {
    let (n_assets, n_periods) = inputs.prices.dim();
    if inputs.signals.dim() != (n_assets, n_periods) {
        return Err(QuantError::InvalidInput("Signals shape mismatch".to_string()));
    }

    let mut equity = inputs.initial_capital;
    let mut equity_curve = Array1::zeros(n_periods);
    let mut returns = Array1::zeros(n_periods);
    let mut prev_weights = Array1::zeros(n_assets);
    let mut trade_count = 0;
    let mut gross_profit = 0.0;
    let mut gross_loss = 0.0;

    for t in 0..n_periods {
        // Target weights from signals
        let target_weights = inputs.signals.column(t).to_owned();
        let target_sum = target_weights.mapv(|x| x.abs()).sum();
        let target_weights = if target_sum > 0.0 { target_weights / target_sum } else { target_weights };

        // Turnover and costs
        let turnover = (&target_weights - &prev_weights).mapv(|x| x.abs()).sum();
        let cost = equity * turnover * inputs.costs_bps / 10000.0;
        equity -= cost;

        // Period return
        let price_returns = if t > 0 {
            let p_t = inputs.prices.column(t);
            let p_tm1 = inputs.prices.column(t - 1);
            &p_t / &p_tm1 - 1.0
        } else {
            Array1::zeros(n_assets)
        };

        let period_return = target_weights.dot(&price_returns);
        equity *= 1.0 + period_return;

        if period_return > 0.0 {
            gross_profit += period_return;
        } else {
            gross_loss += period_return.abs();
        }

        if (target_weights - prev_weights).mapv(|x| x.abs()).sum() > 1e-8 {
            trade_count += 1;
        }

        equity_curve[t] = equity;
        returns[t] = period_return;
        prev_weights = target_weights;
    }

    let total_return = equity / inputs.initial_capital - 1.0;
    let annual_return = (1.0 + total_return).powf(252.0 / n_periods as f64) - 1.0;
    let annual_vol = returns.std(0.0) * (252.0_f64).sqrt();
    let sharpe = returns.mean().unwrap() / returns.std(0.0) * (252.0_f64).sqrt();
    let sortino = sortino_ratio(&returns, 0.0);
    let max_dd = max_drawdown(&returns);
    let cvar = cvar_95(&returns);

    let profit_factor = if gross_loss > 0.0 { gross_profit / gross_loss } else { f64::INFINITY };
    let hit_rate = returns.iter().filter(|&&r| r > 0.0).count() as f64 / n_periods as f64;
    let calmar = if max_dd > 0.0 { annual_return / max_dd } else { f64::INFINITY };
    let avg_trade = if trade_count > 0 { total_return / trade_count as f64 } else { 0.0 };

    Ok(BacktestOutputs {
        equity_curve,
        returns,
        sharpe,
        sortino,
        max_drawdown: max_dd,
        cvar_95: cvar,
        total_return,
        annual_return,
        annual_vol,
        turnover: 0.0, // Simplified
        hit_rate,
        profit_factor,
        calmar,
        trade_count,
        avg_trade,
    })
}

/// ============================================================================
/// MARKET DATA HELPERS
/// ============================================================================

pub fn align_series(series: &[Array1<f64>]) -> Result<Array2<f64>> {
    // All series must have same length - this is a placeholder
    // Real implementation would handle date alignment
    let n = series.len();
    if n == 0 { return Err(QuantError::InvalidInput("No series".to_string())); }
    let len = series[0].len();
    for s in series {
        if s.len() != len {
            return Err(QuantError::InvalidInput("Series length mismatch".to_string()));
        }
    }
    let mut out = Array2::zeros((n, len));
    for (i, s) in series.iter().enumerate() {
        out.row_mut(i).assign(s);
    }
    Ok(out)
}

pub fn log_returns(prices: &Array1<f64>) -> Array1<f64> {
    let mut out = Array1::zeros(prices.len() - 1);
    for i in 1..prices.len() {
        out[i - 1] = (prices[i] / prices[i - 1]).ln();
    }
    out
}

pub fn simple_returns(prices: &Array1<f64>) -> Array1<f64> {
    let mut out = Array1::zeros(prices.len() - 1);
    for i in 1..prices.len() {
        out[i - 1] = prices[i] / prices[i - 1] - 1.0;
    }
    out
}

/// ============================================================================
/// WASM BINDINGS
/// ============================================================================

#[cfg(all(target_arch = "wasm32", not(target_os = "wasi")))]
mod wasm {
    use super::*;
    use wasm_bindgen::prelude::*;
    use serde_wasm_bindgen;

    #[wasm_bindgen]
    pub struct WasmQuant;

    #[wasm_bindgen]
    impl WasmQuant {
        #[wasm_bindgen(constructor)]
        pub fn new() -> Self {
            console_error_panic_hook::set_once();
            Self
        }

        #[wasm_bindgen]
        pub fn black_scholes(&self, inputs: JsValue) -> Result<JsValue, JsValue> {
            let inputs: BlackScholesInputs = serde_wasm_bindgen::from_value(inputs)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let outputs = black_scholes(&inputs)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(serde_wasm_bindgen::to_value(&outputs)?)
        }

        #[wasm_bindgen]
        pub fn implied_vol(&self, market_price: f64, spot: f64, strike: f64, rate: f64, time: f64, div_yield: f64, is_call: bool) -> Result<f64, JsValue> {
            let opt_type = if is_call { OptionType::Call } else { OptionType::Put };
            implied_volatility(market_price, spot, strike, rate, time, div_yield, opt_type)
                .map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen]
        pub fn binomial_tree(&self, inputs: JsValue) -> Result<f64, JsValue> {
            let inputs: BinomialTreeInputs = serde_wasm_bindgen::from_value(inputs)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            binomial_tree_american(&inputs)
                .map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen]
        pub fn optimize_portfolio(&self, inputs: JsValue) -> Result<JsValue, JsValue> {
            // Simplified for WASM - returns basic allocation
            Err(JsValue::from_str("Portfolio optimization not yet implemented in WASM"))
        }

        #[wasm_bindgen]
        pub fn backtest(&self, inputs: JsValue) -> Result<JsValue, JsValue> {
            Err(JsValue::from_str("Backtesting not yet implemented in WASM"))
        }

        #[wasm_bindgen]
        pub fn trader_greeks(&self, inputs: JsValue) -> Result<JsValue, JsValue> {
            let bs_inputs: BlackScholesInputs = serde_wasm_bindgen::from_value(inputs)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let bs_out = black_scholes(&bs_inputs)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let trader = to_trader_units(&bs_out);
            Ok(serde_wasm_bindgen::to_value(&trader)?)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use approx::assert_relative_eq;

    #[test]
    fn test_black_scholes_call() {
        let inputs = BlackScholesInputs {
            spot: 100.0,
            strike: 100.0,
            rate: 0.05,
            vol: 0.2,
            time: 1.0,
            div_yield: 0.0,
            opt_type: OptionType::Call,
        };
        let out = black_scholes(&inputs).unwrap();
        // Known value: ~10.45
        assert_relative_eq!(out.price, 10.45, epsilon = 0.01);
        assert_relative_eq!(out.delta, 0.6368, epsilon = 0.001);
    }

    #[test]
    fn test_black_scholes_put() {
        let inputs = BlackScholesInputs {
            spot: 100.0,
            strike: 100.0,
            rate: 0.05,
            vol: 0.2,
            time: 1.0,
            div_yield: 0.0,
            opt_type: OptionType::Put,
        };
        let out = black_scholes(&inputs).unwrap();
        // Put-call parity: C - P = S - K*e^(-rT)
        let call_inputs = BlackScholesInputs { opt_type: OptionType::Call, ..inputs };
        let call_out = black_scholes(&call_inputs).unwrap();
        let parity = call_out.price - out.price;
        let expected = 100.0 - 100.0 * (-0.05 * 1.0).exp();
        assert_relative_eq!(parity, expected, epsilon = 1e-10);
    }

    #[test]
    fn test_implied_vol() {
        let vol = implied_volatility(10.45, 100.0, 100.0, 0.05, 1.0, 0.0, OptionType::Call).unwrap();
        assert_relative_eq!(vol, 0.2, epsilon = 0.001);
    }

    #[test]
    fn test_binomial_tree_converges() {
        let inputs = BinomialTreeInputs {
            spot: 100.0, strike: 100.0, rate: 0.05, vol: 0.2, time: 1.0,
            div_yield: 0.0, steps: 100, opt_type: OptionType::Call,
        };
        let price = binomial_tree_american(&inputs).unwrap();
        // Should converge to European price for non-dividend stock
        let bs_inputs = BlackScholesInputs { spot: 100.0, strike: 100.0, rate: 0.05, vol: 0.2, time: 1.0, div_yield: 0.0, opt_type: OptionType::Call };
        let bs_price = black_scholes(&bs_inputs).unwrap().price;
        assert_relative_eq!(price, bs_price, epsilon = 0.01);
    }

    #[test]
    fn test_portfolio_optimization() {
        // 3 assets, 100 periods of random returns
        let returns = Array2::from_shape_fn((3, 100), |_| rand::random::<f64>() * 0.02 - 0.01);
        let inputs = PortfolioInputs {
            returns,
            risk_free: 0.02,
            target_return: None,
            long_only: true,
            max_weight: Some(0.5),
        };
        let out = optimize_portfolio(&inputs).unwrap();
        assert!((out.weights.sum() - 1.0).abs() < 1e-6);
        assert!(out.weights.iter().all(|&w| w >= -1e-10));
    }

    #[test]
    fn test_put_call_parity() {
        let inputs = BlackScholesInputs {
            spot: 100.0, strike: 100.0, rate: 0.05, vol: 0.2, time: 1.0,
            div_yield: 0.0, opt_type: OptionType::Call,
        };
        let call = black_scholes(&inputs).unwrap().price;
        let put = black_scholes(&BlackScholesInputs { opt_type: OptionType::Put, ..inputs }).unwrap().price;
        let parity = call - put;
        let expected = 100.0 - 100.0 * (-0.05).exp();
        assert_relative_eq!(parity, expected, epsilon = 1e-10);
    }
}