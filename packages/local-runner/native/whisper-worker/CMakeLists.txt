cmake_minimum_required(VERSION 3.22)
project(vdt_whisper_worker LANGUAGES C CXX)

# Build only the in-process decoder. No web server, runtime plugin scanning,
# architecture-specific build-host tuning or downloads by the executable.
include(FetchContent)
if(POLICY CMP0135)
  cmake_policy(SET CMP0135 NEW)
endif()
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
foreach(flag BUILD_SHARED_LIBS WHISPER_BUILD_IS_DEV WHISPER_BUILD_TESTS
    WHISPER_BUILD_EXAMPLES WHISPER_BUILD_SERVER WHISPER_CURL
    GGML_BACKEND_DL GGML_NATIVE GGML_CCACHE GGML_OPENMP)
  set(${flag} OFF CACHE BOOL "" FORCE)
endforeach()
set(GGML_METAL_EMBED_LIBRARY ON CACHE BOOL "" FORCE)
if(APPLE)
  set(GGML_METAL ON CACHE BOOL "" FORCE)
endif()
if(WIN32)
  # GGML enables AVX2/BMI2 even without native tuning. Keep the single
  # static worker on the Windows x64 baseline, including older processors.
  foreach(flag GGML_AVX GGML_AVX2 GGML_BMI2 GGML_SSE42 GGML_FMA GGML_F16C)
    set(${flag} OFF CACHE BOOL "" FORCE)
  endforeach()
endif()

set(VDT_WHISPER_ARCHIVE "https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v1.9.6"
    CACHE STRING "Pinned whisper.cpp release or local mirror")
FetchContent_Declare(whisper_cpp
    URL "${VDT_WHISPER_ARCHIVE}"
    URL_HASH SHA256=7ab15dc88022d2425ad94dcffd8abbf1b6d7018089b4e48d6b40780738e0b445
    TLS_VERIFY ON)
FetchContent_MakeAvailable(whisper_cpp)
add_executable(vdt-whisper-worker worker.cpp)
target_compile_features(vdt-whisper-worker PRIVATE cxx_std_17)
target_link_libraries(vdt-whisper-worker PRIVATE whisper)
set_target_properties(vdt-whisper-worker PROPERTIES
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin/$<0:>")
configure_file("${whisper_cpp_SOURCE_DIR}/LICENSE" "${CMAKE_BINARY_DIR}/bin/whisper.cpp-LICENSE.txt" COPYONLY)
