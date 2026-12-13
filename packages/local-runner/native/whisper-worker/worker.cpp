// Session-local decoder. The host owns the executable, model, and language.
// stdin  = LE u32(sequence, WAV bytes), followed by one canonical WAV.
// stdout = LE u32(sequence, WAV bytes acknowledged, UTF-8 bytes) + UTF-8.
// Sequence zero announces the selected backend. No filenames or prompts in frames.
#include <ggml-backend.h>
#include <whisper.h>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <memory>
#include <string>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#include <filesystem>
#endif

namespace {
constexpr size_t max_wave = 44 + 12 * 16000 * 2;
constexpr size_t max_text = 80000;

uint32_t number(const uint8_t* p) {
    return p[0] | uint32_t(p[1]) << 8 | uint32_t(p[2]) << 16 | uint32_t(p[3]) << 24;
}

bool decode(const std::vector<uint8_t>& wav, std::vector<float>& samples) {
    const auto* p = wav.data();
    if (std::memcmp(p, "RIFF", 4) || number(p + 4) != wav.size() - 8 ||
        std::memcmp(p + 8, "WAVEfmt ", 8) || number(p + 16) != 16 ||
        number(p + 20) != (1u << 16 | 1u) || number(p + 24) != 16000 ||
        number(p + 28) != 32000 || number(p + 32) != (16u << 16 | 2u) ||
        std::memcmp(p + 36, "data", 4) || number(p + 40) != wav.size() - 44) return false;
    samples.resize((wav.size() - 44) / 2);
    for (size_t i = 0; i < samples.size(); ++i) {
        const int raw = p[44 + 2*i] | p[45 + 2*i] << 8;
        samples[i] = float(raw > 32767 ? raw - 65536 : raw) / 32768.0f;
    }
    return true;
}

bool reply(uint32_t sequence, uint32_t input, const std::string& text) {
    const uint32_t header[] = {sequence, input, uint32_t(text.size())};
    return std::fwrite(header, 1, sizeof(header), stdout) == sizeof(header)
        && std::fwrite(text.data(), 1, text.size(), stdout) == text.size()
        && std::fflush(stdout) == 0;
}

int run(const std::string& model, const std::string& language, const std::string& backend) {
    if (backend != "cpu" && backend != "metal") return 2;
    if (language != "auto" && whisper_lang_id(language.c_str()) < 0) return 2;
    // No transcripts, file paths, or other diagnostics leave the worker.
    whisper_log_set([](ggml_log_level, const char*, void*) {}, nullptr);
    auto options = whisper_context_default_params();
    options.use_gpu = backend == "metal";
    if (options.use_gpu && !ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_GPU)
                        && !ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_IGPU)) return 3;
    std::unique_ptr<whisper_context, decltype(&whisper_free)> ctx(
        whisper_init_from_file_with_params(model.c_str(), options), whisper_free);
    if (!ctx || !reply(0, 0, backend)) return 3;

    auto params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    params.n_threads = 4;
    params.greedy.best_of = 1;
    params.language = language.c_str();
    // Provisional fragments overlap. Never condition a decode on earlier text.
    params.no_context = true;
    params.print_progress = params.print_realtime = params.print_timestamps = false;
    for (uint32_t sequence = 1; sequence != 0; ++sequence) {
        uint32_t header[2];
        const auto size = std::fread(header, 1, sizeof(header), stdin);
        if (size == 0 && std::feof(stdin)) return 0;
        if (size != sizeof(header) || header[0] != sequence || header[1] < 46 ||
            header[1] > max_wave || header[1] % 2) return 4;
        std::vector<uint8_t> wav(header[1]);
        std::vector<float> samples;
        if (std::fread(wav.data(), 1, wav.size(), stdin) != wav.size() || !decode(wav, samples)) return 4;
        if (whisper_full(ctx.get(), params, samples.data(), int(samples.size())) != 0) return 5;
        std::string transcript;
        for (int s = 0; s < whisper_full_n_segments(ctx.get()); ++s) {
            transcript += whisper_full_get_segment_text(ctx.get(), s);
            if (transcript.size() > max_text) return 5;
        }
        if (!reply(sequence, header[1], transcript)) return 6;
    }
    return 0;
}
} // namespace

#ifdef _WIN32
int wmain(int argc, wchar_t** argv) {
    if (argc != 4 || _setmode(_fileno(stdin), _O_BINARY) < 0 || _setmode(_fileno(stdout), _O_BINARY) < 0) return 2;
    return run(std::filesystem::path(argv[1]).u8string(), std::filesystem::path(argv[2]).u8string(),
               std::filesystem::path(argv[3]).u8string());
}
#else
int main(int argc, char** argv) {
    if (argc != 4) return 2;
    return run(argv[1], argv[2], argv[3]);
}
#endif
