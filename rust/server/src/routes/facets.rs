//! Facet (distinct value) routes.

use std::sync::Arc;

use crate::AppState;

/// Routes owned by this module, merged into the API router.
pub fn router() -> axum::Router<Arc<AppState>> {
    axum::Router::new()
}
