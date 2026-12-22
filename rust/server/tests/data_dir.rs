//! No test may read or write a real library, integration tests included.

#[test]
fn the_data_directory_of_a_test_is_temporary() {
    assert!(aurora_core::paths::DATA_DIR.starts_with(std::env::temp_dir()));
}
